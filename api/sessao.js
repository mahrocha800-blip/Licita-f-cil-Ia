// POST /api/sessao — emite um token de sessão assinado (HMAC v2).
// Corpo: { supabaseToken } — o access token do Supabase Auth do
// usuário (obtido no login/cadastro do site).
//
// O servidor VERIFICA o JWT do Supabase de verdade (assinatura
// ES256 no JWKS do projeto, emissor, audiência e validade) e lê
// o plano do usuário na tabela public.assinaturas. O plano NÃO
// é mais declarado pelo navegador: sem JWT válido, não há token;
// com JWT válido, o plano é o que está no banco (ou "gratuito"
// se não houver registro ou a leitura falhar por RLS).
// O token é enviado pelo site nas chamadas a /api/chat,
// /api/analise e /api/pncp (cabeçalho Authorization: Bearer).
import {
  emitirTokenSessao,
  ipDoCliente,
  verificarLimite,
  responderLimite,
  verificarTokenSupabase,
  buscarPlanoSupabase,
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

  const { supabaseToken } = req.body || {};

  if (typeof supabaseToken !== "string" || !supabaseToken.trim()) {
    return res.status(401).json({
      error: "Faça login no site para continuar.",
    });
  }

  // 1. Verifica o JWT do Supabase (assinatura, emissor, validade).
  const usuario = await verificarTokenSupabase(supabaseToken.trim());
  if (!usuario) {
    return res.status(401).json({
      error: "Sessão inválida ou expirada. Entre novamente no site.",
    });
  }

  // 2. Lê o plano no banco (tabela assinaturas). Sem registro ou
  // sem leitura, o plano é "gratuito" — seguro por padrão.
  const { plano, leituraOk } = await buscarPlanoSupabase(
    usuario.userId,
    supabaseToken.trim()
  );

  const token = emitirTokenSessao(usuario.email, plano, usuario.userId);
  if (!token) {
    return res.status(500).json({
      error: "Sessão indisponível no servidor no momento.",
    });
  }

  return res.status(200).json({
    token,
    plano,
    email: usuario.email,
    planoVerificadoNoBanco: leituraOk,
    expiraEmDias: 30,
  });
}
