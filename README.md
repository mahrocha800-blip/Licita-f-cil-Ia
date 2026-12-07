Licita Fácil IA

Plataforma de inteligência artificial para ajudar MEIs, microempresas e pequenos fornecedores a participar de licitações públicas.

Objetivo

Simplificar a participação em compras públicas por meio de tecnologia e inteligência artificial.

Primeira versão

* Assistente de IA para fornecedores.
* Orientação sobre licitações.
* Análise de editais.
* Identificação de documentos necessários.
* Apoio na preparação de propostas.

Tecnologias planejadas

* GitHub
* Vercel
* Supabase
* Expo
* API do PNCP

Idioma

Português brasileiro.

## Versão completa

- Assistente de IA para dúvidas sobre licitações (`/api/chat`).
- Busca de oportunidades no PNCP (`/api/pncp`) com filtros por palavra-chave, modalidade e município, selo de compatibilidade com MEI e alertas de prazos.
- Análise inteligente de editais com Gemini (`/api/analise`).
- Checklist de documentos de habilitação (salvo no navegador).
- Simulador de custos e margem de lucro.
- Histórico de licitações acompanhadas (salvo no navegador).
- Planos de assinatura (Gratuito, Pro R$ 19,90/mês e Premium R$ 39,90/mês — valores sugeridos; o pagamento ainda não está ativo).

O site usa apenas fontes oficiais (PNCP e Compras.gov.br) para as oportunidades e nunca inventa licitações, editais ou prazos.

## Conta e limites dos planos (login real com Supabase, 2026-12-05)

- Cadastro e login no site com **Supabase Auth** (e-mail/senha verificados no servidor; confirmação por e-mail ativada — o usuário confirma o e-mail e depois entra). Todo usuário novo começa no plano Gratuito (registro na tabela `public.assinaturas`).
- Gratuito (R$ 0): chat com IA (5 perguntas por dia), busca no PNCP (10 oportunidades por busca), checklist de documentos e simulador.
- Pro (R$ 19,90/mês): chat ilimitado, busca no PNCP completa, análise de edital com IA, alertas de prazos e histórico de acompanhadas.
- Premium (R$ 39,90/mês): tudo do Pro + busca automática de oportunidades compatíveis (**em breve** — ainda não funciona) e prioridade no suporte.
- **O plano é lido do banco pelo servidor:** `POST /api/sessao` verifica o JWT do Supabase (assinatura ES256 no JWKS do projeto) e lê o plano na tabela `assinaturas` antes de emitir o token de sessão (HMAC v2). O navegador não declara mais o plano — tokens v1 (plano declarado) são recusados. Se a leitura do plano falhar (ex.: política RLS), o plano cai para "gratuito" (seguro por padrão).
- Projeto Supabase: `licita-facil-ia` (Free, São Paulo), URL `https://ldgmirpnmsnezuepnibw.supabase.co`. A chave **anon** é pública por projeto e vai no frontend; a chave **service_role nunca** deve ser usada no site nem guardada no repositório.

## Proteção das APIs no servidor (correção pós-auditoria final, 2026-12-05)

A auditoria final encontrou 3 problemas altos: travas só no frontend (as APIs respondiam sem login), PNCP instável e sem limite de uso nas APIs de IA. Correções aplicadas:

- **Token de sessão assinado (HMAC):** `POST /api/sessao` emite um token (válido 30 dias) após o login; o site o envia no cabeçalho `Authorization: Bearer` nas chamadas às APIs. O segredo é a variável `LICITA_SEGREDO_SESSAO` na Vercel (recomendado: valor aleatório longo) ou, sem ela, derivado da `GEMINI_API_KEY`. Código compartilhado em `api/_lib.js`.
- **Travas de plano no servidor:** `/api/analise` exige token com plano Pro/Premium — chamada direta sem login responde **403**. `/api/chat` aplica a quota do plano no servidor. `/api/pncp` devolve 10 itens (visitante/Gratuito) ou até 50 (Pro/Premium com token).
- **Limites de uso (rate limiting) por IP e por dia, com 429 educada:**
  - `/api/chat`: 20/hora por IP + 5/dia (visitante/Gratuito) ou 100/dia (Pro/Premium — teto de segurança, o plano é "ilimitado").
  - `/api/analise`: 10/hora por IP + 20/dia por conta (só Pro/Premium).
  - `/api/pncp`: 30/hora por IP.
  - `/api/sessao`: 10/hora por IP.
- **Retry com backoff:** chamadas à IA (retry só para 502/503/504 — 429 não é repetido, para não gastar cota à toa) e a cada página do PNCP (até 3 tentativas por página, com 403/429/502/503/504). Cache do PNCP em memória passou de 5 para 10 min. Mensagem clara quando o PNCP está fora após os retries.
- **IA com fallback (2026-12-05):** a Gemini é tentada primeiro; se a cota diária dela esgotar (429) ou ela falhar com 5xx, o chat e a análise usam a **Groq** (plano gratuito, modelos `openai/gpt-oss-120b` e `openai/gpt-oss-20b`) como reserva, lendo `GROQ_API_KEY` da variável de ambiente na Vercel. O modelo `llama-3.3-70b-versatile` passou a ser só Enterprise na Groq e devolve 404 no plano gratuito — não usar. Se as duas falharem e a causa for cota, a resposta diz que o limite diário da IA foi atingido. A cota da Gemini esgotou em 2026-12-05 e renova por volta das 05:00 (Brasília) do dia seguinte.
- Os limites são em memória por instância do servidor (sem banco) — em picos de tráfego com várias instâncias, a quota pode ser aplicada por instância. É suficiente para proteger a cota da Gemini; a quota exata por usuário só vem com o banco de dados.

### ⚠️ O que FALTA para ativar pagamentos (não pule esta parte)

A autenticação agora é real no servidor (Supabase) e o plano é lido do banco. Antes de vender, ainda falta:

1. **Criação de assinaturas pela função segura `public.criar_assinatura(plano)`** (SECURITY DEFINER, aplicada no SQL Editor do Supabase): o usuário autenticado cria ou troca só a própria linha, só com plano "gratuito" ou "pro"; o RLS continua bloqueando inserção direta e a leitura da própria linha continua liberada (sem ela, todo mundo cai para "gratuito"). O site chama a função via `POST /api/assinatura` (nunca insere direto na tabela). Com a service_role NUNCA no site. **Atenção — fase de teste:** a função deixa qualquer usuário ativar o Pro sozinho; antes de ligar pagamentos reais, o Pro só pode ser concedido pela confirmação do pagamento (caminho do servidor) e esta função deve passar a aceitar só "gratuito" (ou ser removida).
2. **Teste de ponta a ponta com uma conta confirmada:** a confirmação por e-mail está ativada no Supabase, então o teste completo (cadastro → confirmar e-mail → login → token → análise Pro) precisa de uma conta com e-mail confirmado, ou de desligar a confirmação no painel do Supabase para testes. Até aqui foi testado: verificação de JWT (válido/forjado/expirado), leitura do plano, token v2 e recusa de token v1 — todos em teste local; e cadastro real (usuário de teste criado, e-mail de confirmação enviado, login bloqueado corretamente até confirmar).
3. **Integração do pagamento** (Kiwify, Stripe ou Mercado Pago — a definir): quando o pagamento confirmar, o plano na tabela `assinaturas` passa a "pro"/"premium" e o servidor passa a emitir o token com o plano pago.
4. **Opcional, recomendado:** criar a variável de ambiente `LICITA_SEGREDO_SESSAO` na Vercel (projeto licita-facil-ia, Production) com um valor aleatório longo, para o segredo do token não depender da chave da Gemini.
5. Depois disso, **nova auditoria de segurança** e só então a ativação dos pagamentos.

