// POST /api/analise — análise inteligente de edital (Gemini).
//
// Proteção no servidor (correção pós-auditoria final, 2026-12-05):
// - Função do plano Pro/Premium: exige token de sessão válido
//   com plano "pro" ou "premium". Sem token, ou com plano
//   Gratuito, responde 403 — chamada direta sem login NÃO
//   funciona mais. O site mostra o aviso de upgrade.
// - Freio de rajada: 10 análises/hora por IP.
// - Quota diária: 20 análises/dia por conta (ou por IP).
// - Retry com backoff na chamada à Gemini (502/503/429 ou
//   falha de rede, até 3 tentativas).
import {
  ipDoCliente,
  sessaoDaRequisicao,
  verificarLimite,
  dataHojeSP,
  responderLimite,
  fetchComRetry,
} from "./_lib.js";

export const maxDuration = 60;

const LIMITE_RAJADA_HORA = 10;
const LIMITE_DIA_ANALISES = 20;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido.",
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({
      error: "A chave da IA não está configurada.",
    });
  }

  const { texto } = req.body || {};

  if (
    typeof texto !== "string" ||
    texto.trim().length < 100 ||
    texto.length > 50000
  ) {
    return res.status(400).json({
      error:
        "Cole o texto do edital (entre 100 e 50.000 caracteres) para analisar.",
    });
  }

  // ---- Trava de plano no servidor ----
  // Análise de edital é função do plano Pro. Sem login com plano
  // Pro/Premium, a chamada direta é recusada (antes respondia
  // 200 para qualquer um — falha apontada na auditoria final).
  const sessao = sessaoDaRequisicao(req);
  if (!sessao || (sessao.plano !== "pro" && sessao.plano !== "premium")) {
    return res.status(403).json({
      error:
        "A análise inteligente de editais com IA é uma função do plano Pro (R$ 19,90/mês). Entre com sua conta no site — a assinatura será liberada em breve, sem cobrança nesta versão.",
      requerPlano: "pro",
    });
  }

  // ---- Limites no servidor (antes de gastar cota da Gemini) ----
  const ip = ipDoCliente(req);

  const rajada = verificarLimite(
    "analise:rajada:" + ip,
    LIMITE_RAJADA_HORA,
    3600 * 1000
  );
  if (!rajada.permitido) {
    return responderLimite(
      res,
      "Você fez muitas análises em pouco tempo. Aguarde alguns minutos e tente novamente.",
      rajada.aguardarMs
    );
  }

  const quota = verificarLimite(
    "analise:dia:" + dataHojeSP() + ":conta:" + sessao.email,
    LIMITE_DIA_ANALISES,
    24 * 3600 * 1000
  );
  if (!quota.permitido) {
    return responderLimite(
      res,
      "Você atingiu o limite diário de segurança do plano " +
        sessao.plano +
        " (20 análises por dia). Tente novamente amanhã.",
      quota.aguardarMs
    );
  }

  const prompt = `Você é o Licita Fácil IA, assistente especializado em licitações públicas brasileiras. Analise o texto de edital abaixo, que foi colado pelo usuário, e responda em linguagem simples, para um MEI ou microempresa com pouca experiência.

REGRAS OBRIGATÓRIAS:
- Use SOMENTE as informações que estão no texto do edital. Não invente prazos, valores, documentos, produtos ou exigências.
- Quando uma informação não estiver no texto, escreva exatamente: "Não informado no texto do edital."
- Não garanta que o usuário vai vencer a licitação.
- Ao final, lembre o usuário de conferir o edital original completo e as fontes oficiais (PNCP e Compras.gov.br).

Responda nestas seções, nesta ordem:
1. Resumo simples — o que é esta licitação, em poucas frases.
2. O que o governo quer comprar — produtos ou serviços e quantidades, se informados.
3. Documentos de habilitação — lista dos documentos exigidos, se informados.
4. Prazos importantes — datas de envio de proposta, sessão, entrega, se informadas.
5. Riscos e pontos de atenção — exigências difíceis, garantias, multas ou impedimentos, se informados.

TEXTO DO EDITAL:
${texto.trim()}`;

  try {
    const resposta = await fetchComRetry(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-flash-latest:generateContent",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          systemInstruction: {
            parts: [{
              text: "Você é o Licita Fácil IA, assistente especializado em licitações públicas brasileiras. Analise apenas o texto fornecido pelo usuário. Não invente leis, prazos, valores ou editais. Diferencie o que está no texto do que não foi informado.",
            }],
          },
          contents: [{
            role: "user",
            parts: [{ text: prompt }],
          }],
        }),
      },
      { tentativas: 3, atrasoInicialMs: 1000, timeoutMs: 20000 }
    );

    const dados = await resposta.json();

    if (!resposta.ok) {
      return res.status(502).json({
        error: "Não foi possível analisar o edital agora.",
      });
    }

    const analise =
      dados.candidates?.[0]?.content?.parts
        ?.map((parte) => parte.text || "")
        .join("\n");

    if (!analise) {
      return res.status(502).json({
        error: "A IA não retornou uma análise.",
      });
    }

    return res.status(200).json({
      analise,
      aviso:
        "Análise feita apenas com o texto colado. Confira sempre o edital original completo no PNCP antes de participar. Esta análise não garante vitória na licitação.",
    });
  } catch (erro) {
    return res.status(500).json({
      error: "Erro ao conectar com a inteligência artificial.",
    });
  }
}
