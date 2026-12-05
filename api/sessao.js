// POST /api/sessao — emite um token de sessão assinado.
// Corpo: { email, plano } — plano em "gratuito" | "pro" | "premium".
// O token é enviado pelo site nas chamadas a /api/chat,
// /api/analise e /api/pncp (cabeçalho Authorization: Bearer).
//
// ATENÇÃO — limitação honesta: nesta versão o plano é DECLARADO
// pelo navegador, porque a conta ainda é local (não há banco de
// dados de usuários no servidor). O token impede chamadas sem
// sessão e sem limite, e o servidor aplica quotas por IP, mas
// NÃO prova que o plano foi pago. A prova do plano pago só vem
// com autenticação real no servidor (Supabase) — veja o README.
import {
  emitirTokenSessao,
  ipDoCliente,
  verificarLimite,
  responderLimite,
} from "./_lib.js";

export const maxDuration = 10;

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido.",
    });
  }

  // Freio contra emissão de tokens em massa: 10/hora por IP.
  const ip = ipDoCliente(req);
  const limite = verificarLimite("sessao:" + ip, 10, 3600 * 1000);
  if (!limite.permitido) {
    return responderLimite(
      res,
      "Muitas tentativas de login. Aguarde alguns minutos e tente novamente.",
      limite.aguardarMs
    );
  }

  const { email, plano } = req.body || {};

  if (
    typeof email !== "string" ||
    email.trim().length > 120 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())
  ) {
    return res.status(400).json({
      error: "Informe um e-mail válido.",
    });
  }

  if (!["gratuito", "pro", "premium"].includes(plano)) {
    return res.status(400).json({
      error: "Plano inválido.",
    });
  }

  const token = emitirTokenSessao(email.trim().toLowerCase(), plano);
  if (!token) {
    return res.status(500).json({
      error: "Sessão indisponível no servidor no momento.",
    });
  }

  return res.status(200).json({
    token,
    plano,
    expiraEmDias: 30,
  });
}
