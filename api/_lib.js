// ============================================================
// api/_lib.js — proteção das APIs do Licita Fácil IA.
// Arquivo com "_" no nome NÃO vira função na Vercel: é só um
// módulo importado por api/chat.js, api/analise.js, api/pncp.js
// e api/sessao.js.
//
// O QUE ISTO FAZ (correção pós-auditoria final, 2026-12-05):
// 1. Token de sessão assinado (HMAC) — o site pede um token em
//    /api/sessao após o login e o envia nas chamadas às APIs.
//    O servidor verifica a assinatura e o plano ANTES de gastar
//    cota da Gemini ou do PNCP.
// 2. Limite de uso (rate limiting) por IP e por dia, em memória.
// 3. fetch com retry e backoff exponencial (PNCP e Gemini).
//
// LIMITAÇÃO HONESTA — leia antes de vender:
// O plano dentro do token é DECLARADO pelo navegador (a conta
// hoje é local, sem banco de dados no servidor). Qualquer pessoa
// que chame /api/sessao com plano="pro" recebe um token Pro.
// O que esta camada FECHA de verdade: chamadas sem token e sem
// limite, e o esgotamento da cota da Gemini por loops. O que
// ela NÃO fecha: alguém forjar o plano Pro. Para fechar isso
// é preciso autenticação real no servidor (Supabase): o
// servidor passa a verificar e-mail/senha e o plano PAGO no
// banco, e só então emite o token. Veja o README, seção
// "O que falta para ativar pagamentos".
// ============================================================
import crypto from "node:crypto";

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
export function emitirTokenSessao(email, plano) {
  const segredo = segredoSessao();
  if (!segredo) return null;
  const carga = {
    e: email,
    p: plano,
    exp: Date.now() + 30 * 24 * 3600 * 1000,
  };
  const cargaB64 = Buffer.from(JSON.stringify(carga)).toString("base64url");
  const assinatura = crypto
    .createHmac("sha256", segredo)
    .update(cargaB64)
    .digest("base64url");
  return cargaB64 + "." + assinatura;
}

// Verifica a assinatura e a validade. Devolve { email, plano } ou null.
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
    if (!carga.e || !["gratuito", "pro", "premium"].includes(carga.p)) {
      return null;
    }
    if (Date.now() > carga.exp) return null;
    return { email: carga.e, plano: carga.p };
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
