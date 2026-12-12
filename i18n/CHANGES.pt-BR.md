# Registro de alterações — Funcionalidades locais do 9router1

Registro contínuo de cada funcionalidade construída sobre o 9Router original neste repositório.
As notas de versão do upstream ficam em [`CHANGELOG.md`](../CHANGELOG.md); este arquivo registra apenas o trabalho local.
Mais recente primeiro, agrupado por data (de `git log` + `specs/`).

Legenda: `spec` = especificação em `specs/<NNN>-…/` · `docs` = documentação de design em `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> O arquivo em inglês é o canônico. As traduções são espelhos em `i18n/CHANGES.<locale>.md` e podem ficar desatualizadas.

---

## 2026-12-12

- **Melhorias de performance do Code Mode** (`spec 028`) — cache de registro de servidor por execução em `hubManager.ensureConnected`, concorrência configurável (`MCP_CODE_MODE_MAX_CONCURRENCY`, padrão 4) e taxa (`MCP_CODE_MODE_RUNS_PER_MIN`, padrão 20). Verificou-se que chamadas MCP paralelas já funcionavam; o custo era a leitura do banco a cada chamada, não o sandbox.
- **Offload de armazenamento híbrido para Supabase REST** (`spec 027`) — repositórios pesados (detalhes de requisição, uso, memórias…) movidos para um backend Supabase REST com fallback SQLite, depois caminho de leitura e fallback REST para os repositórios pesados restantes. Selecionado em `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **Lista de providers** — a lista de providers no cliente usa o tamanho de página padrão fixo.

## 2026-12-11

- **Upgrade de exclusão de Combo** (`spec 026`) — excluir modelos por combo; selo de contagem regressiva de bench nos cartões de combo.
- **Tratamento de erros e resiliência de Combo** (`spec 023`).
- **OAuth centralizado no MCP Hub** (`spec 025`) — Hub OAuth passa a ser o padrão para novos servidores MCP OAuth, Direct OAuth mantido como modo opt-in; teste de conexão por servidor.
- **CommandCode** — listagem/sincronização de modelos do catálogo público, limites de contexto do nível gratuito fixados, `maxOutput` anunciado limitado a 200k (teto zod do upstream).
- **SSE** — desempacotamento de argumentos de ferramenta por schema, timeouts de keepAlive do servidor.
- **Build** — imports opcionais de `pg` / langgraph marcados como `webpackIgnore`.

## 2026-12-10

- **Estratégia Plan–Execute de Combo** (`spec 020`) — o modo auto planeja com o modelo brain antes de executar com o worker; o cache de resposta é ignorado nos turnos internos de planner/worker e o `reasoning_content` é extraído.
- **Persistência dual-store** (`spec 022`) — estado sem estado persistido no banco, roteamento opcional para o data-plane Postgres via `DATABASE_URL`.
- **Sincronização de modelos do provider** (`spec 024`) — botão "Sync models" por provider.
- **Provider OpenTyphoon** com modelos de nível gratuito.
- **Correção da fila ao vivo** — recursão do workflow-selector interrompida, execuções pendentes/agent obsoletas limpas.

## 2026-12-09

- **Automação de workflow por chat** (`spec 021`) — workflows expostos como modelos virtuais e acionados por mensagem de chat.
- **CLI Agents** (`spec 020`) — runner `pi` e pipeline multi-etapa model + CLI.
- **Pré-checagem de contexto do Combo** (`spec 018`) — limite de contexto verificado antes do dispatch, limites aprendidos de erros 400.
- **Segurança do cache semântico** (`spec 019`) — cache isolado por `systemHash`, correção de falso positivo após um "hi" sem relação.
- **Auto-reparo de SSE** — continuação automática de respostas truncadas/corrompidas e chamadas de ferramenta vazadas; detecção de listas de arquivos puros, texto intercalado e loops; mais tentativas de continuação.
- **Providers** — Zro adicionado, catálogo Ollama atualizado, lista do OpenCode Free sincronizada com o catálogo ao vivo, transporte do Vertex AI Express corrigido, fallback de ambiente `pi` para processos filhos.
- **UI de uso** — abas do dashboard de agents integradas e polidas; layout de Recent Requests estabilizado.
- **Embeddings** — `encoding_format: float` padrão omitido para Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — análise de economia de prompt cache, escopo cross-provider e global, cache semântico, L2 Redis, regras de rota, mascaramento de padrões.
- **Delegation v2** (`spec 012`) — guardrails ativos (nudge de loop-breaker, escalonamento automático), inspeção de comandos de shell, hash normalizado de erros, triagem por intenção.
- **Model Agents + Delegation unificados** (`spec 011`) — correlação por execução, visões de detalhe, UI em abas, tabela de varredura e trace de ferramentas com `callId`/modo/ação/`errorHash`.
- **Expansão do Quota tracker** (`spec 006`–`009`) — rastreamento de fallback de cota, orçamentos por conexão, especificações de expansão de fontes.
- **BytePlus** — endpoint `/api/v3` e catálogo de modelos ao vivo.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — replay de streaming, L2 SQLite, singleflight, headers de controle de cache, tokens/custo economizados, estabilidade de prompt cache.
- **Mensagens de erro** — mensagem JSON escapada do upstream desempacotada via `extractUpstreamMessage`.
- **Kado** recebe `safety_identifier` estável para chaves comerciais.

## 2026-12-06

- **Cache de resposta** (`spec 003`) — opt-in, fail-open, com suíte Vitest.
- **Auto-block de Combo** (`spec 002`) — bench de membros com falha por tipo de erro, ordenação fallbackPool, restauração de saúde em 1 clique, eventos de auditoria de 30 dias.
- **Cliente OAuth 2.1 do MCP Hub** (`spec 004`) para o Code Mode.
- **Code Mode** inicial: sandbox QuickJS WASM em processo filho com suporte a TypeScript.
- **Resiliência de Combo** — failover de modelos descontinuados (410 `ModelDeprecated`), remoção de system-reminders vazados, failover quando o contexto do harness é ecoado.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub centralizado, `~/.agents/skills` como única loja canônica, sincronização de symlinks para todos os harnesses, perfis, detecção de skills duplicadas, adaptador MCP `9router-skills`.
- **Code Mode M2** (`docs/code-mode/`) — `run_code` em sandbox, auth upstream delegado, relatório de recursos e superfícies de API, SDK `@9router/code-mode-client`.
- **Auto-papéis de orquestração** (`spec 001`) — papéis de modelo derivados automaticamente das estatísticas e atribuídos à orquestração do combo.

## 2026-11-28 → 2026-12-02

- **Model Agents** rastreamento em tempo real por requisição no grafo de agentes, rastreamento automático de requisições reais de chat.
- **Prompt Instructions** página de gerenciamento própria com atribuição de requisição por instrução.
- **Web Fetch & Search** provider no dashboard; auditoria das respostas do web mirror.
- **Gemini Web** provider com tratamento nativo de resposta, conversores de formato, navegador via proxy, cadeia de fallback de contexto + juiz.
- **Copilot** lista de modelos ao vivo limitada por entitlement da conta.
- **Token saver** dobra turnos de histórico mais antigos quando o prompt excede o orçamento de contexto.
- **Open-SSE services** atualizados (detecção e normalização de wall, fallback de cota, failover de resposta vazia).
- Correções: orçamento de key-limit lido da chave em uso, ids nulos de modelo protegidos em `/v1/models`, `function_call_output` órfãos removidos, respostas truncadas de modelo único continuadas, sessões H2 envenenadas do OpenCode repetidas.

---

## Índice de especificações

Cada spec numerada em `specs/` mapeia para uma entrada acima:

| Spec | Funcionalidade |
| --- | --- |
| 001 | Auto-papéis de orquestração |
| 002 | Auto-block de modelos com falha no Combo |
| 003 | Cache de resposta automático |
| 004 | Cliente OAuth integrado do MCP Hub |
| 005 | Upgrade do Cache v2 |
| 006 | Expansão do Quota tracker |
| 007 | Delegação de agentes limitada |
| 008 | Rastreamento de fallback de cota |
| 009 | Expansão de fontes de cota |
| 010 | Implementação completa de i18n |
| 011 | Model Agents e Delegation unificados |
| 012 | Guardrails ativos da Delegation v2 |
| 013 | Aba Cache e Response Cache v3 |
| 014 | Escopo de cache cross-provider e global |
| 015 | Cache de requisições com tools e âncora de prompt |
| 016 | Cache v4 (semântico, regras de rota, mascaramento, L2 Redis) |
| 017 | Atualização de modelos do OpenCode |
| 018 | Pré-checagem de contexto do Combo |
| 019 | Segurança do cache semântico |
| 020 | Pipeline de workflow de agentes |
| 021 | Automação de workflow por chat |
| 022 | Persistência dual-store |
| 023 | Tratamento de erros e resiliência de Combo |
| 024 | Sincronização automática de modelos dos providers |
| 025 | OAuth centralizado no MCP Hub |
| 026 | Upgrade de exclusão de Combo |
| 027 | Offload de armazenamento híbrido |
| 028 | Melhorias de performance do Code Mode |

---

Traduções: [`i18n/CHANGES.*.md`](./) — para adicionar um idioma, copie `CHANGES.md` para
`i18n/CHANGES.<locale>.md`, traduza e adicione ao seletor acima.
