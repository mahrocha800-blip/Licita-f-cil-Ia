// POST /api/chat — assistente de licitações (Gemini + Groq).
//
// Proteção no servidor (correção pós-auditoria final, 2026-12-05):
// - Freio de rajada: 20 perguntas/hora por IP.
// - Quota diária por plano: visitante ou Gratuito = 5/dia;
//   Pro/Premium (com token de sessão válido) = 100/dia —
//   "ilimitado" no plano, com teto de segurança contra abuso.
//   Sem token, a quota é por IP. Com token, é por conta.
// - Retry com backoff na chamada à IA (502/503/504).
// - Resposta 429 educada quando o limite é atingido.
//
// IA com fallback (2026-12-05): a Gemini é tentada primeiro;
// se a cota diária dela esgotar (429) ou ela falhar com 5xx,
// o chat usa a Groq (plano gratuito) como reserva. Se as
// duas falharem, a resposta explica que o limite diário da
// IA foi atingido. 429 da Gemini não é repetido.
import {
  ipDoCliente,
  sessaoDaRequisicao,
  verificarLimite,
  dataHojeSP,
  responderLimite,
  gerarTextoIA,
} from "./_lib.js";

export const maxDuration = 60;

const LIMITE_RAJADA_HORA = 20;
const LIMITE_DIA_GRATUITO = 5;
const LIMITE_DIA_PRO = 100;

const INSTRUCAO_SISTEMA =
  "Você é o Licita Fácil IA, assistente especializado em licitações públicas brasileiras. Oriente MEIs, microempresas e pequenos fornecedores em linguagem simples. Explique regras com cuidado, não invente leis, prazos ou editais. Diferencie orientação geral de exigências específicas de cada edital. Recomende conferir o edital e fontes oficiais.";

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido.",
    });
  }

  if (!process.env.GEMINI_API_KEY && !process.env.GROQ_API_KEY) {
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

  // ---- Limites no servidor (antes de gastar cota da IA) ----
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
    const resultado = await gerarTextoIA({
      instrucaoSistema: INSTRUCAO_SISTEMA,
      promptUsuario: pergunta.trim(),
    });

    if (!resultado.texto) {
      if (resultado.cotaEsgotada) {
        return res.status(502).json({
          error:
            "O limite diário da inteligência artificial foi atingido. Tente novamente mais tarde — a cota renova todos os dias.",
          debug: { erro: resultado.erro, groqStatus: resultado.groqStatus },
        });
      }
      return res.status(502).json({
        error: "Não foi possível consultar a inteligência artificial.",
        debug: { erro: resultado.erro, groqStatus: resultado.groqStatus },
      });
    }

    return res.status(200).json({ resposta: resultado.texto });
  } catch (erro) {
    return res.status(500).json({
      error: "Erro ao conectar com a inteligência artificial.",
    });
  }
}
