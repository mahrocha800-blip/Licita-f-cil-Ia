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

