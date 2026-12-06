// ============================================================
// api/_lib.js — proteção das APIs do Licita Fácil IA.
// Arquivo com "_" no nome NÃO vira função na Vercel: é só um
// módulo importado por api/chat.js, api/analise.js, api/pncp.js
// e api/sessao.js.
//
// O QUE ISTO FAZ:
// 1. Token de sessão assinado (HMAC, v2) — o site pede um token
//    em /api/sessao após o login e o envia nas chamadas às APIs.
//    O servidor verifica a assinatura e o plano ANTES de gastar
//    cota da Gemini ou do PNCP.
// 2. Verificação do login com Supabase Auth (desde 2026-12-05):
//    /api/sessao só emite token para quem apresenta um JWT do
//    Supabase válido (assinatura ES256 conferida no JWKS do
//    projeto) e lê o plano do usuário na tabela
//    public.assinaturas. O plano NÃO é mais declarado pelo
//    navegador. Tokens v1 (plano declarado) são recusados.
// 3. Limite de uso (rate limiting) por IP e por dia, em memória.
// 4. fetch com retry e backoff exponencial (PNCP e Gemini).
//
// LIMITAÇÃO HONESTA — leia antes de vender:
// - A leitura do plano depende da política RLS da tabela
//   assinaturas permitir a leitura da própria linha pelo usuário
//   autenticado. Se a leitura falhar, o plano cai para
//   "gratuito" (seguro: ninguém ganha Pro por engano) e o
//   problema é registrado no README.
// - Os limites são em memória por instância do servidor.
// ============================================================
import crypto from "node:crypto";

// ---- Supabase (projeto licita-facil-ia) ----
// A URL e a chave ANON são públicas por projeto do Supabase:
// a chave anon vai no frontend de qualquer jeito e só permite
// o que as políticas RLS deixam. A chave service_role NUNCA
// deve aparecer aqui. Variáveis de ambiente (Vercel) têm
// prioridade sobre os valores abaixo.
export const SUPABASE_URL =
  process.env.SUPABASE_URL ||
  "https://ldgmirpnmsnezuepnibw.supabase.co";
export const SUPABASE_ANON_KEY =
  process.env.SUPABASE_ANON_KEY ||
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImxkZ21pcnBubXNuZXp1ZXBuaWJ3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTY0NjcyMDMsImV4cCI6MjExMjA0MzIwM30.8WJeYc0qMYQZ0qKQ6z8JINqEPiAqZa8jYWZSDkssIwM";

const PLANOS_VALIDOS = ["gratuito", "pro", "premium"];

// Cache do JWKS do Supabase (chaves públicas ES256), 1 hora.
let __jwks = { chaves: null, buscadoEm: 0 };

async function buscarJwks() {
  const agora = Date.now();
  if (__jwks.chaves && agora - __jwks.buscadoEm < 3600 * 1000) {
    return __jwks.chaves;
  }
  const r = await fetchComRetry(
    SUPABASE_URL + "/auth/v1/.well-known/jwks.json",
    { headers: { apikey: SUPABASE_ANON_KEY } },
    { tentativas: 2, atrasoInicialMs: 500, timeoutMs: 8000 }
  );
  if (!r.ok) throw new Error("JWKS " + r.status);
  const dados = await r.json();
  __jwks = { chaves: dados.keys || [], buscadoEm: agora };
  return __jwks.chaves;
}

function decodificarJwtParte(parte) {
  return JSON.parse(Buffer.from(parte, "base64url").toString("utf8"));
}

// Assinaturas ES256 de JWT são R||S crus (64 bytes), mas o
// crypto do Node espera assinatura ECDSA em formato DER.
// Sem esta conversão, TODOS os tokens válidos são recusados
// (bug encontrado na NEXA AI e corrigido no Licita em
// 2026-12-05 — antes, /api/sessao devolvia 401 para qualquer
// login válido).
function assinaturaParaDer(assinaturaCrua) {
  const r = assinaturaCrua.subarray(0, 32);
  const s = assinaturaCrua.subarray(32, 64);
  const inteiroDer = (b) => {
    let v = Buffer.from(b);
    while (v.length > 1 && v[0] === 0) v = v.subarray(1);
    if (v[0] & 0x80) v = Buffer.concat([Buffer.from([0]), v]);
    return Buffer.concat([Buffer.from([0x02, v.length]), v]);
  };
  const corpo = Buffer.concat([inteiroDer(r), inteiroDer(s)]);
  return Buffer.concat([Buffer.from([0x30, corpo.length]), corpo]);
}

// Verifica um access token do Supabase Auth de verdade:
// assinatura ES256 no JWKS do projeto, emissor, audiência e
// validade. Devolve { userId, email } ou null.
export async function verificarTokenSupabase(accessToken) {
  try {
    if (typeof accessToken !== "string") return null;
    const partes = accessToken.split(".");
    if (partes.length !== 3) return null;
    const cabecalho = decodificarJwtParte(partes[0]);
    const carga = decodificarJwtParte(partes[1]);
    if (cabecalho.alg !== "ES256" || !cabecalho.kid) return null;
    if (carga.iss !== SUPABASE_URL + "/auth/v1") return null;
    if (carga.aud !== "authenticated" || !carga.sub) return null;
    if (typeof carga.exp !== "number" || Date.now() / 1000 > carga.exp) {
      return null;
    }
    let chaves = await buscarJwks();
    let jwk = chaves.find((k) => k.kid === cabecalho.kid);
    if (!jwk) {
      // Chave nova (rotação): busca o JWKS de novo uma vez.
      __jwks = { chaves: null, buscadoEm: 0 };
      chaves = await buscarJwks();
      jwk = chaves.find((k) => k.kid === cabecalho.kid);
    }
    if (!jwk) return null;
    const chavePublica = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const entradaAssinada = partes[0] + "." + partes[1];
    const assinatura = assinaturaParaDer(Buffer.from(partes[2], "base64url"));
    const ok = crypto
      .createVerify("SHA256")
      .update(entradaAssinada)
      .verify(chavePublica, assinatura);
    if (!ok) return null;
    return { userId: carga.sub, email: (carga.email || "").toLowerCase() };
  } catch {
    return null;
  }
}

// Lê o plano do usuário na tabela public.assinaturas, com o
// próprio token dele (vale o que o RLS permitir). Devolve
// { plano, leituraOk }. Se a leitura falhar, o plano é
// "gratuito" — seguro: ninguém ganha Pro por engano.
export async function buscarPlanoSupabase(userId, accessToken) {
  try {
    const url =
      SUPABASE_URL +
      "/rest/v1/assinaturas?user_id=eq." +
      encodeURIComponent(userId) +
      "&select=plano&limit=1";
    const r = await fetchComRetry(
      url,
      {
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: "Bearer " + accessToken,
          Accept: "application/json",
        },
      },
      { tentativas: 2, atrasoInicialMs: 500, timeoutMs: 8000 }
    );
    if (!r.ok) return { plano: "gratuito", leituraOk: false };
    const linhas = await r.json();
    const plano = Array.isArray(linhas) && linhas[0]?.plano;
    if (PLANOS_VALIDOS.includes(plano)) {
      return { plano, leituraOk: true };
    }
    return { plano: "gratuito", leituraOk: true };
  } catch {
    return { plano: "gratuito", leituraOk: false };
  }
}

// Segredo do servidor para assinar os tokens de sessão.
// Recomendado: variável LICITA_SEGREDO_SESSAO na Vercel (valor
// aleatório longo). Sem ela, o segredo é derivado da
// GEMINI_API_KEY, que já é um segredo só do servidor.
function segredoSessao() {
  const base =
    process.env.LICITA_SEGREDO_SESSAO || process.env.GEMINI_API_KEY || "";
  if (!base) return null;
  return crypto
    .createHash("sha256")
    .update("licita-facil-sessao:" + base)
    .digest();
}

// Emite um token "carga.assinatura" (base64url), válido por 30 dias.
// v2 (Supabase, 2026-12-05): o plano vem do banco, verificado no
// servidor — tokens v1 (plano declarado pelo navegador) são
// recusados em verificarTokenSessao.
export function emitirTokenSessao(email, plano, userId) {
  const segredo = segredoSessao();
  if (!segredo) return null;
  const carga = {
    v: 2,
    e: email,
    p: plano,
    u: userId || null,
    exp: Date.now() + 30 * 24 * 3600 * 1000,
  };
  const cargaB64 = Buffer.from(JSON.stringify(carga)).toString("base64url");
  const assinatura = crypto
    .createHmac("sha256", segredo)
    .update(cargaB64)
    .digest("base64url");
  return cargaB64 + "." + assinatura;
}

// Verifica a assinatura e a validade. Devolve { email, plano, userId } ou null.
export function verificarTokenSessao(token) {
  try {
    if (typeof token !== "string") return null;
    const partes = token.split(".");
    if (partes.length !== 2) return null;
    const [cargaB64, assinatura] = partes;
    const segredo = segredoSessao();
    if (!segredo) return null;
    const esperado = crypto
      .createHmac("sha256", segredo)
      .update(cargaB64)
      .digest("base64url");
    const a = Buffer.from(assinatura, "base64url");
    const b = Buffer.from(esperado, "base64url");
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const carga = JSON.parse(
      Buffer.from(cargaB64, "base64url").toString("utf8")
    );
    // v2 obrigatório: tokens v1 tinham o plano declarado pelo
    // navegador e não valem mais.
    if (carga.v !== 2) return null;
    if (!carga.e || !["gratuito", "pro", "premium"].includes(carga.p)) {
      return null;
    }
    if (Date.now() > carga.exp) return null;
    return { email: carga.e, plano: carga.p, userId: carga.u || null };
  } catch {
    return null;
  }
}

// Lê o token do cabeçalho Authorization: Bearer <token> ou do
// corpo (_sessao). Devolve { email, plano } ou null.
export function sessaoDaRequisicao(req) {
  const auth = req.headers?.authorization || "";
  const m = /^Bearer\s+(.+)$/.exec(auth);
  const token =
    m?.[1] ||
    (req.body && typeof req.body === "object" ? req.body._sessao : null);
  return token ? verificarTokenSessao(token) : null;
}

// Plano da requisição: "pro"/"premium" só com token válido.
// Sem token ou token inválido, vale "gratuito".
export function planoDaRequisicao(req) {
  const sessao = sessaoDaRequisicao(req);
  return sessao ? sessao.plano : "gratuito";
}

// IP do visitante (primeiro da lista x-forwarded-for da Vercel).
export function ipDoCliente(req) {
  const fwd = (req.headers?.["x-forwarded-for"] || "")
    .split(",")[0]
    .trim();
  return (
    fwd || req.headers?.["x-real-ip"] || req.socket?.remoteAddress || "desconhecido"
  );
}

// ------------------------------------------------------------
// Limite de uso em memória (por instância do servidor).
// verificarLimite(chave, max, janelaMs) — devolve
// { permitido, aguardarMs }. A janela é fixa a partir do
// primeiro uso. Para quota diária, use a data no formato
// AAAA-MM-DD (horário de Brasília) como parte da chave.
// ------------------------------------------------------------
const BALDES = new Map();

export function verificarLimite(chave, max, janelaMs) {
  const agora = Date.now();
  let balde = BALDES.get(chave);
  if (!balde || agora >= balde.resetEm) {
    balde = { usos: 0, resetEm: agora + janelaMs };
    BALDES.set(chave, balde);
  }
  if (balde.usos >= max) {
    return { permitido: false, aguardarMs: balde.resetEm - agora };
  }
  balde.usos += 1;
  // Limpeza eventual para o mapa não crescer sem fim.
  if (BALDES.size > 10000) {
    for (const [k, v] of BALDES) {
      if (agora >= v.resetEm) BALDES.delete(k);
    }
  }
  return { permitido: true, aguardarMs: 0 };
}

// Data de hoje no horário de Brasília (UTC-3), AAAA-MM-DD.
export function dataHojeSP() {
  return new Date(Date.now() - 3 * 3600 * 1000).toISOString().slice(0, 10);
}

// Resposta 429 educada, com Retry-After para o navegador.
export function responderLimite(res, mensagem, aguardarMs) {
  const segundos = Math.max(1, Math.ceil((aguardarMs || 60000) / 1000));
  res.setHeader("Retry-After", String(segundos));
  return res.status(429).json({
    error: mensagem,
    retryAfterSegundos: segundos,
  });
}

// ------------------------------------------------------------
// fetch com retry e backoff exponencial (+ jitter).
// Repete quando a rede falha ou o status está em
// statusRepetiveis (padrão: 429, 502, 503, 504).
// Devolve a última resposta (mesmo com erro) ou lança o
// último erro de rede se nunca houve resposta.
// ------------------------------------------------------------
export async function fetchComRetry(
  url,
  opcoes,
  {
    tentativas = 3,
    atrasoInicialMs = 1000,
    timeoutMs = 15000,
    statusRepetiveis = [429, 502, 503, 504],
  } = {}
) {
  let ultimoErro = null;
  let ultimaResposta = null;
  for (let i = 0; i < tentativas; i++) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const r = await fetch(url, { ...opcoes, signal: ctrl.signal });
      clearTimeout(t);
      if (r.ok || !statusRepetiveis.includes(r.status)) return r;
      ultimaResposta = r;
      ultimoErro = new Error("HTTP " + r.status);
    } catch (e) {
      clearTimeout(t);
      ultimoErro = e;
    }
    if (i < tentativas - 1) {
      const atraso =
        atrasoInicialMs * Math.pow(2, i) + Math.floor(Math.random() * 500);
      await new Promise((resolve) => setTimeout(resolve, atraso));
    }
  }
  if (ultimaResposta) return ultimaResposta;
  throw ultimoErro || new Error("Falha de rede");
}

// ------------------------------------------------------------
// IA com fallback: Gemini primeiro, Groq como reserva.
// (2026-12-05 — a cota diária gratuita da Gemini esgotou e o
// chat parou de responder. A Groq, plano gratuito, entra
// quando a Gemini falha, para o produto não ficar sem IA.)
//
// REGRAS:
// - 429 da Gemini (cota esgotada) NÃO é repetido: repetir
//   queima cota à toa. O retry só vale para 502/503/504.
// - A chave da Groq é lida de process.env.GROQ_API_KEY em
//   tempo de execução (variável na Vercel). NUNCA escreva o
//   valor de nenhuma chave no código.
// - Modelo Groq: openai/gpt-oss-120b primeiro e
//   openai/gpt-oss-20b como segunda opção (plano gratuito,
//   endpoint OpenAI-compatível da Groq).
// ------------------------------------------------------------
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
// Modelos Groq no plano gratuito (Developer) em 2026-12-05:
// "openai/gpt-oss-120b" primeiro e "openai/gpt-oss-20b" como
// segunda opção se o primeiro falhar. O modelo
// "llama-3.3-70b-versatile" passou a ser só Enterprise e
// devolve 404 no plano gratuito — não usar.
const GROQ_MODELOS = ["openai/gpt-oss-120b", "openai/gpt-oss-20b"];
const GEMINI_MODELO = "gemini-flash-latest";

function extrairTextoGemini(dados) {
  return (
    dados.candidates?.[0]?.content?.parts
      ?.map((parte) => parte.text || "")
      .join("\n")
      .trim() || ""
  );
}

// Uma chamada à Gemini. Devolve { ok, texto } ou
// { ok: false, status, cotaEsgotada }.
async function chamarGemini(apiKey, instrucaoSistema, promptUsuario) {
  try {
    const resposta = await fetchComRetry(
      "https://generativelanguage.googleapis.com/v1beta/models/" +
        GEMINI_MODELO +
        ":generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{ text: instrucaoSistema }],
          },
          contents: [{ role: "user", parts: [{ text: promptUsuario }] }],
        }),
      },
      { tentativas: 2, atrasoInicialMs: 1000, timeoutMs: 20000, statusRepetiveis: [502, 503, 504] }
    );
    if (!resposta.ok) {
      return {
        ok: false,
        status: resposta.status,
        cotaEsgotada: resposta.status === 429,
      };
    }
    const dados = await resposta.json();
    const texto = extrairTextoGemini(dados);
    if (!texto) return { ok: false, status: 502, cotaEsgotada: false };
    return { ok: true, texto };
  } catch {
    return { ok: false, status: 0, cotaEsgotada: false };
  }
}

// Uma chamada à Groq (reserva). Tenta os modelos gratuitos em
// ordem e devolve { ok, texto } ou { ok: false, status, semChave }.
async function chamarGroq(instrucaoSistema, promptUsuario) {
  const chave = process.env.GROQ_API_KEY;
  if (!chave) return { ok: false, semChave: true };
  let ultimoStatus = 0;
  for (const modelo of GROQ_MODELOS) {
    try {
      const resposta = await fetchComRetry(
        GROQ_URL,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "Bearer " + chave,
          },
          body: JSON.stringify({
            model: modelo,
            messages: [
              { role: "system", content: instrucaoSistema },
              { role: "user", content: promptUsuario },
            ],
            temperature: 0.3,
            max_tokens: 2048,
          }),
        },
        { tentativas: 2, atrasoInicialMs: 1000, timeoutMs: 20000, statusRepetiveis: [502, 503, 504] }
      );
      if (!resposta.ok) {
        ultimoStatus = resposta.status;
        // Modelo indisponível (404): tenta o próximo da lista.
        if (resposta.status === 404) continue;
        return { ok: false, status: resposta.status };
      }
      const dados = await resposta.json();
      const texto = (dados.choices?.[0]?.message?.content || "").trim();
      if (!texto) return { ok: false, status: 502 };
      return { ok: true, texto };
    } catch {
      ultimoStatus = 0;
    }
  }
  return { ok: false, status: ultimoStatus };
}

// Gera texto com a IA: tenta a Gemini primeiro; se ela falhar
// por cota (429) ou erro do servidor (5xx), usa a Groq.
// Devolve { texto, provedor } ou { erro, cotaEsgotada }.
// "provedor" é "gemini" ou "groq" — quem respondeu.
export async function gerarTextoIA({ instrucaoSistema, promptUsuario }) {
  const chaveGemini = process.env.GEMINI_API_KEY;
  let cotaGeminiEsgotada = false;

  if (chaveGemini) {
    const g = await chamarGemini(chaveGemini, instrucaoSistema, promptUsuario);
    if (g.ok) return { texto: g.texto, provedor: "gemini" };
    cotaGeminiEsgotada = !!g.cotaEsgotada;
    // Só vale a pena tentar a reserva quando a Gemini falhou
    // por cota ou erro do servidor — não por erro de entrada.
    const valeFallback = g.status === 429 || g.status >= 500 || g.status === 0;
    if (!valeFallback) {
      return { erro: "gemini", cotaEsgotada: cotaGeminiEsgotada };
    }
  }

  const q = await chamarGroq(instrucaoSistema, promptUsuario);
  if (q.ok) return { texto: q.texto, provedor: "groq" };
  if (q.semChave) {
    return {
      erro: "sem-chave-reserva",
      cotaEsgotada: cotaGeminiEsgotada,
    };
  }
  return { erro: "groq", cotaEsgotada: cotaGeminiEsgotada };
}
