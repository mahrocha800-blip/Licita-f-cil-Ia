// POST /api/assinatura — cria ou troca a assinatura do próprio usuário
// (planos Gratuito e Pro) pela função segura public.criar_assinatura
// no Supabase.
//
// POR QUE UM ENDPOINT E NÃO INSERT DIRETO:
// - O RLS da tabela assinaturas bloqueia INSERT direto do cliente
//   (403) — e deve continuar bloqueando. O navegador NUNCA insere
//   direto na tabela.
// - A função roda como SECURITY DEFINER e confere, dentro do banco:
//   quem chama está autenticado, só cria/troca a própria linha e só
//   aceita os planos "gratuito" e "pro".
// - Este endpoint só repassa: verifica o JWT do Supabase de verdade
//   (mesma verificação de /api/sessao), valida o plano e chama a
//   função com o token do próprio usuário (é o token dele que define
//   o auth.uid() dentro da função).
//
// ATENÇÃO — FASE DE TESTE: qualquer usuário logado pode ativar o Pro
// sozinho por aqui, sem pagar. É proposital nesta etapa (não há
// pagamento ativo e é preciso testar o Pro). ANTES de ligar pagamentos
// reais, o Pro só pode ser concedido pela confirmação do pagamento
// (caminho do servidor) e a função deve passar a aceitar só
// "gratuito" (ou ser removida). Não vender com ela deste jeito.
//
// Depois de trocar o plano, o site renova o token de sessão
// (/api/sessao relê o plano do banco) — ver pedirUpgrade() no
// index.html.
import {
  ipDoCliente,
  verificarLimite,
  responderLimite,
  verificarTokenSupabase,
  SUPABASE_URL,
  SUPABASE_ANON_KEY,
  fetchComRetry,
} from "./_lib.js";

export const maxDuration = 10;

const PLANOS_PERMITIDOS = ["gratuito", "pro"];

export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({
      error: "Método não permitido.",
    });
  }

  // Freio contra trocas de plano em massa: 10/hora por IP.
  const ip = ipDoCliente(req);
  const limite = verificarLimite("assinatura:" + ip, 10, 3600 * 1000);
  if (!limite.permitido) {
    return responderLimite(
      res,
      "Muitas tentativas. Aguarde alguns minutos e tente novamente.",
      limite.aguardarMs
    );
  }

  const { supabaseToken, plano } = req.body || {};

  const planoPedido =
    typeof plano === "string" ? plano.trim().toLowerCase() : "";
  if (!PLANOS_PERMITIDOS.includes(planoPedido)) {
    return res.status(400).json({
      error: "Plano inválido. Escolha Gratuito ou Pro.",
    });
  }

  if (typeof supabaseToken !== "string" || !supabaseToken.trim()) {
    return res.status(401).json({
      error: "Faça login no site para continuar.",
    });
  }

  // Verifica o JWT do Supabase de verdade (assinatura ES256 no
  // JWKS do projeto, emissor, audiência e validade).
  const usuario = await verificarTokenSupabase(supabaseToken.trim());
  if (!usuario) {
    return res.status(401).json({
      error: "Sessão inválida ou expirada. Entre novamente no site.",
    });
  }

  // Chama a função segura com o token do próprio usuário: dentro
  // da função, auth.uid() é o id dele — a função só cria ou troca
  // a linha desse usuário e só aceita Gratuito ou Pro.
  let r;
  try {
    r = await fetchComRetry(
      SUPABASE_URL + "/rest/v1/rpc/criar_assinatura",
      {
        method: "POST",
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: "Bearer " + supabaseToken.trim(),
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ p_plano: planoPedido }),
      },
      { tentativas: 2, atrasoInicialMs: 500, timeoutMs: 8000 }
    );
  } catch {
    return res.status(502).json({
      error: "Não foi possível falar com o banco de dados agora. Tente novamente.",
    });
  }

  // Função ainda não instalada no banco (migração não aplicada).
  if (r.status === 404) {
    return res.status(503).json({
      error: "A criação de assinaturas ainda não foi instalada no banco de dados.",
    });
  }

  let dados = null;
  try {
    dados = await r.json();
  } catch {
    dados = null;
  }

  if (!r.ok) {
    const msg = (dados && (dados.message || dados.error || dados.msg)) || "";
    if (/plano inv.lido/i.test(msg)) {
      return res.status(400).json({
        error: "Plano inválido. Escolha Gratuito ou Pro.",
      });
    }
    if (/autenticado/i.test(msg)) {
      return res.status(401).json({
        error: "Sessão inválida ou expirada. Entre novamente no site.",
      });
    }
    return res.status(500).json({
      error: "Não foi possível criar a assinatura agora. Tente novamente.",
    });
  }

  const planoFinal =
    dados && typeof dados.plano === "string" ? dados.plano : planoPedido;
  return res.status(200).json({ ok: true, plano: planoFinal });
}
