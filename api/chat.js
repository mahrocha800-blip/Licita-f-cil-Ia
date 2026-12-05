// POST /api/chat — assistente de licitações (Gemini).
//
// Proteção no servidor (correção pós-auditoria final, 2026-12-05):
// - Freio de rajada: 20 perguntas/hora por IP.
// - Quota diária por plano: visitante ou Gratuito = 5/dia;
//   Pro/Premium (com token de sessão válido) = 100/dia —
//   "ilimitado" no plano, com teto de segurança contra abuso.
//   Sem token, a quota é por IP. Com token, é por conta.
// - Retry com backoff na chamada à Gemini (502/503/429 ou
//   falha de rede, até 3 tentativas).
// - Resposta 429 educada quando o limite é atingido.
import {
  ipDoCliente,
  sessaoDaRequisicao,
  verificarLimite,
  dataHojeSP,
  responderLimite,
  fetchComRetry,
} from "./_lib.js";

export const maxDuration = 60;

const LIMITE_RAJADA_HORA = 20;
const LIMITE_DIA_GRATUITO = 5;
const LIMITE_DIA_PRO = 100;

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

  const { pergunta } = req.body || {};

  if (
    typeof pergunta !== "string" ||
    !pergunta.trim() ||
    pergunta.length > 4000
  ) {
    return res.status(400).json({
      error: "Digite uma pergunta válida de até 4.000 caracteres.",
    });
  }

  // ---- Limites no servidor (antes de gastar cota da Gemini) ----
  const ip = ipDoCliente(req);
  const sessao = sessaoDaRequisicao(req);
  const plano = sessao ? sessao.plano : "gratuito";

  const rajada = verificarLimite(
    "chat:rajada:" + ip,
    LIMITE_RAJADA_HORA,
    3600 * 1000
  );
  if (!rajada.permitido) {
    return responderLimite(
      res,
      "Você fez muitas perguntas em pouco tempo. Aguarde alguns minutos e tente novamente.",
      rajada.aguardarMs
    );
  }

  const donoQuota = sessao ? "conta:" + sessao.email : "ip:" + ip;
  const limiteDia =
    plano === "gratuito" ? LIMITE_DIA_GRATUITO : LIMITE_DIA_PRO;
  const quota = verificarLimite(
    "chat:dia:" + dataHojeSP() + ":" + donoQuota,
    limiteDia,
    24 * 3600 * 1000
  );
  if (!quota.permitido) {
    return responderLimite(
      res,
      plano === "gratuito"
        ? "Você atingiu o limite do plano Gratuito: 5 perguntas por dia. O limite renova amanhã. O plano Pro tem perguntas ilimitadas — a assinatura será liberada em breve, sem cobrança nesta versão."
        : "Você atingiu o limite diário de segurança do plano " +
            plano +
            " (100 perguntas por dia). Tente novamente amanhã.",
      quota.aguardarMs
    );
  }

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
              text: "Você é o Licita Fácil IA, assistente especializado em licitações públicas brasileiras. Oriente MEIs, microempresas e pequenos fornecedores em linguagem simples. Explique regras com cuidado, não invente leis, prazos ou editais. Diferencie orientação geral de exigências específicas de cada edital. Recomende conferir o edital e fontes oficiais.",
            }],
          },
          contents: [{
            role: "user",
            parts: [{ text: pergunta.trim() }],
          }],
        }),
      },
      { tentativas: 3, atrasoInicialMs: 1000, timeoutMs: 20000 }
    );

    const dados = await resposta.json();

    if (!resposta.ok) {
      // DIAGNÓSTICO TEMPORÁRIO (2026-12-05): expor status e corpo
      // do erro da Gemini para identificar a causa. Reverter após.
      let corpoErro = "";
      try {
        corpoErro = JSON.stringify(dados).slice(0, 300);
      } catch {
        corpoErro = "";
      }
      return res.status(502).json({
        error: "Não foi possível consultar a inteligência artificial.",
        diagnostico: "Gemini HTTP " + resposta.status + " " + corpoErro,
      });
    }

    const texto =
      dados.candidates?.[0]?.content?.parts
        ?.map((parte) => parte.text || "")
        .join("\n");

    if (!texto) {
      return res.status(502).json({
        error: "A IA não retornou uma resposta.",
      });
    }

    return res.status(200).json({ resposta: texto });
  } catch (erro) {
    return res.status(500).json({
      error: "Erro ao conectar com a inteligência artificial.",
    });
  }
}
