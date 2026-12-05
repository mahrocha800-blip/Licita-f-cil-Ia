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
- Planos de assinatura (Gratuito, Pro R$ 19,90/mês e Premium R$ 49,90/mês — valores sugeridos; o pagamento ainda não está ativo).

O site usa apenas fontes oficiais (PNCP e Compras.gov.br) para as oportunidades e nunca inventa licitações, editais ou prazos.

## Conta e limites dos planos (terceira correção)

- Cadastro e login simples no site (nome, e-mail e senha). Todo usuário novo começa no plano Gratuito.
- Gratuito (R$ 0): chat com IA (5 perguntas por dia), busca no PNCP (10 oportunidades por busca), checklist de documentos e simulador.
- Pro (R$ 19,90/mês): chat ilimitado, busca no PNCP completa, análise de edital com IA, alertas de prazos e histórico de acompanhadas.
- Premium (R$ 49,90/mês): tudo do Pro + busca automática de oportunidades compatíveis (**em breve** — ainda não funciona) e prioridade no suporte.
- As travas são aplicadas no frontend. **Autenticação local (navegador) nesta etapa:** a conta fica salva no `localStorage` deste navegador (senha guardada como hash SHA-256). Não há autenticação real no servidor nem cobrança real — nenhum dado de cartão é pedido. Antes de ativar pagamentos, a autenticação deve migrar para o servidor (ex.: Supabase) e as travas devem ser aplicadas também nas APIs; isso será verificado na auditoria final de segurança.

## Proteção das APIs no servidor (correção pós-auditoria final, 2026-12-05)

A auditoria final encontrou 3 problemas altos: travas só no frontend (as APIs respondiam sem login), PNCP instável e sem limite de uso nas APIs de IA. Correções aplicadas:

- **Token de sessão assinado (HMAC):** `POST /api/sessao` emite um token (válido 30 dias) após o login; o site o envia no cabeçalho `Authorization: Bearer` nas chamadas às APIs. O segredo é a variável `LICITA_SEGREDO_SESSAO` na Vercel (recomendado: valor aleatório longo) ou, sem ela, derivado da `GEMINI_API_KEY`. Código compartilhado em `api/_lib.js`.
- **Travas de plano no servidor:** `/api/analise` exige token com plano Pro/Premium — chamada direta sem login responde **403**. `/api/chat` aplica a quota do plano no servidor. `/api/pncp` devolve 10 itens (visitante/Gratuito) ou até 50 (Pro/Premium com token).
- **Limites de uso (rate limiting) por IP e por dia, com 429 educada:**
  - `/api/chat`: 20/hora por IP + 5/dia (visitante/Gratuito) ou 100/dia (Pro/Premium — teto de segurança, o plano é "ilimitado").
  - `/api/analise`: 10/hora por IP + 20/dia por conta (só Pro/Premium).
  - `/api/pncp`: 30/hora por IP.
  - `/api/sessao`: 10/hora por IP.
- **Retry com backoff:** chamadas à Gemini (até 3 tentativas) e a cada página do PNCP (até 3 tentativas por página, com 403/429/502/503/504). Cache do PNCP em memória passou de 5 para 10 min. Mensagem clara quando o PNCP está fora após os retries.
- Os limites são em memória por instância do servidor (sem banco) — em picos de tráfego com várias instâncias, a quota pode ser aplicada por instância. É suficiente para proteger a cota da Gemini; a quota exata por usuário só vem com o banco de dados.

### ⚠️ O que FALTA para ativar pagamentos (não pule esta parte)

A camada acima fecha chamadas sem limite e sem sessão, mas **não prova que o plano foi pago**: o plano dentro do token ainda é declarado pelo navegador, porque não há banco de dados de usuários no servidor. Qualquer pessoa que chame `/api/sessao` com `plano: "pro"` recebe um token Pro. Para vender de verdade, falta:

1. **A Mah cria um projeto no Supabase** (supabase.com, plano gratuito): criar o projeto, ativar Authentication (login por e-mail/senha) e criar uma tabela de assinaturas com o plano de cada usuário.
2. **A Mah me passa o URL do projeto e a chave anônima do Supabase** (ou conecta o Supabase aqui) — eu troco o `/api/sessao` para verificar e-mail/senha e o plano PAGO no banco antes de emitir o token, e o plano passa a ser lido do banco, não do navegador.
3. **Opcional, recomendado:** criar a variável de ambiente `LICITA_SEGREDO_SESSAO` na Vercel (projeto licita-facil-ia, Production) com um valor aleatório longo, para o segredo do token não depender da chave da Gemini.
4. Depois disso, nova auditoria de segurança e só então a integração do pagamento (Kiwify, Stripe ou Mercado Pago — a definir).

