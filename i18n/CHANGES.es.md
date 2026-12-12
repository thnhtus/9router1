# Registro de cambios — Funciones locales de 9router1

Registro continuo de cada función construida sobre el 9Router original en este repositorio.
Las notas de versión del upstream están en [`CHANGELOG.md`](../CHANGELOG.md); este archivo solo registra el trabajo local.
Más reciente primero, agrupado por fecha (de `git log` + `specs/`).

Leyenda: `spec` = especificación en `specs/<NNN>-…/` · `docs` = documentación de diseño en `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> El archivo en inglés es el canónico. Las traducciones en `i18n/CHANGES.<locale>.md` pueden quedar desfasadas.

---

## 2026-12-12

- **Mejoras de rendimiento de Code Mode** (`spec 028`) — caché de registro de servidor por ejecución en `hubManager.ensureConnected`, concurrencia (`MCP_CODE_MODE_MAX_CONCURRENCY`, por defecto 4) y tasa (`MCP_CODE_MODE_RUNS_PER_MIN`, por defecto 20) configurables. Se verificó que las llamadas MCP en paralelo ya funcionaban; el coste era la lectura de la BD en cada llamada, no el sandbox.
- **Descarga de almacenamiento híbrido a Supabase REST** (`spec 027`) — repos pesados (detalles de petición, uso, memorias…) movidos a un backend Supabase REST con respaldo SQLite, después ruta de lectura y respaldo REST para los repos pesados restantes. Se elige en `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **Lista de providers** — la lista de providers en el cliente usa el tamaño de página por defecto fijo.

## 2026-12-11

- **Mejora de exclusión de Combo** (`spec 026`) — excluir modelos por combo; insignia de cuenta atrás de bench en las tarjetas de combo.
- **Manejo de errores y resiliencia de Combo** (`spec 023`).
- **OAuth centralizado en el MCP Hub** (`spec 025`) — Hub OAuth es ahora lo predeterminado para servidores MCP OAuth nuevos, Direct OAuth se mantiene como modo opcional; prueba de conexión por servidor.
- **CommandCode** — listado/sincronización de modelos del catálogo público, límites de contexto del nivel gratuito fijados, `maxOutput` anunciado limitado a 200k (techo zod del upstream).
- **SSE** — desenvuelto de argumentos de herramienta según schema, timeouts keepAlive del servidor.
- **Build** — imports opcionales de `pg` / langgraph marcados como `webpackIgnore`.

## 2026-12-10

- **Estrategia Plan–Execute de Combo** (`spec 020`) — el modo auto planifica con el modelo brain antes de ejecutar con el worker; la caché de respuestas se omite en turnos internos de planner/worker y se extrae `reasoning_content`.
- **Persistencia dual-store** (`spec 022`) — estado sin estado guardado en la BD, enrutamiento opcional al data-plane Postgres vía `DATABASE_URL`.
- **Sincronización de modelos de provider** (`spec 024`) — botón "Sync models" por provider.
- **Provider OpenTyphoon** con modelos de nivel gratuito.
- **Corrección de la cola en vivo** — se detiene la recursión del workflow-selector, se limpian ejecuciones pendientes/agent obsoletas.

## 2026-12-09

- **Automatización de workflow desde el chat** (`spec 021`) — workflows expuestos como modelos virtuales y activados por mensaje de chat.
- **CLI Agents** (`spec 020`) — runner `pi` y pipeline multietapa model + CLI.
- **Prechequeo de contexto de Combo** (`spec 018`) — límite de contexto comprobado antes del dispatch, límites aprendidos de errores 400.
- **Seguridad de la caché semántica** (`spec 019`) — caché aislada por `systemHash`, corrección de falso positivo tras un "hi" sin relación.
- **Autorreparación de SSE** — continuación automática de respuestas truncadas/corruptas y tool calls filtrados; detección de listas de archivos simples, texto intercalado, bucles; más reintentos de continuación.
- **Providers** — añadido Zro, catálogo Ollama actualizado, lista de OpenCode Free sincronizada con el catálogo en vivo, transporte de Vertex AI Express corregido, fallback de entorno `pi` para procesos hijos.
- **UI de uso** — pestañas del panel de agents integradas y pulidas; diseño de Recent Requests estabilizado.
- **Embeddings** — se omite `encoding_format: float` por defecto para Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — analítica de ahorro de prompt cache, ámbito cross-provider y global, caché semántica, L2 en Redis, reglas de ruta, enmascarado de patrones.
- **Delegation v2** (`spec 012`) — guardarraíles activos (nudge de loop-breaker, auto-escalado), inspección de comandos shell, hash normalizado de errores, triaje según intención.
- **Model Agents + Delegation unificados** (`spec 011`) — correlación por ejecución, vistas de detalle, UI por pestañas, tabla de escaneo y traza de herramientas con `callId`/modo/acción/`errorHash`.
- **Expansión del Quota tracker** (`spec 006`–`009`) — seguimiento de fallback de cuota, presupuestos por conexión, especificaciones de expansión de fuentes.
- **BytePlus** — endpoint `/api/v3` y catálogo de modelos en vivo.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — replay de streaming, L2 SQLite, singleflight, cabeceras de control de caché, estadísticas de tokens/coste ahorrados, estabilidad de prompt cache.
- **Mensajes de error** — mensaje JSON escapado del upstream desenvuelto via `extractUpstreamMessage`.
- **Kado** recibe un `safety_identifier` estable para claves comerciales.

## 2026-12-06

- **Caché de respuestas** (`spec 003`) — opt-in, fail-open, con suite Vitest.
- **Auto-block de Combo** (`spec 002`) — bench de miembros fallidos por tipo de error, orden de fallbackPool, restauración de salud en 1 clic, eventos de auditoría de 30 días.
- **Cliente OAuth 2.1 del MCP Hub** (`spec 004`) para Code Mode.
- **Code Mode** inicial: sandbox QuickJS WASM en proceso hijo con soporte de TypeScript.
- **Resiliencia de Combo** — failover de modelos obsoletos (410 `ModelDeprecated`), se eliminan system-reminders filtrados, failover cuando el contexto del harness se refleja.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub centralizado, `~/.agents/skills` como único almacén canónico, sincronización de symlinks con todos los harness, perfiles, detección de skills duplicadas, adaptador MCP `9router-skills`.
- **Code Mode M2** (`docs/code-mode/`) — `run_code` en sandbox, auth upstream delegada, informe de recursos y superficies de API, SDK `@9router/code-mode-client`.
- **Auto-roles de orquestación** (`spec 001`) — roles de modelo derivados de estadísticas y asignados a la orquestación del combo.

## 2026-11-28 → 2026-12-02

- **Model Agents** seguimiento en tiempo real por petición en el grafo de agentes, seguimiento automático de peticiones reales de chat.
- **Prompt Instructions** página de gestión propia con atribución de peticiones por instrucción.
- **Web Fetch & Search** provider en el panel; auditoría de respuestas del web mirror.
- **Gemini Web** provider con manejo nativo de respuestas, conversores de formato, navegador vía proxy, cadena de fallback de contexto + juez.
- **Copilot** lista de modelos en vivo limitada por el entitlement de la cuenta.
- **Token saver** pliega turnos antiguos del historial cuando el prompt supera el presupuesto de contexto.
- **Open-SSE services** actualizados (detección y normalización de wall, fallback de cuota, failover de respuesta vacía).
- Correcciones: presupuesto de key-limit leído de la clave en uso, ids de modelo nulos protegidos en `/v1/models`, `function_call_output` huérfanos eliminados, respuestas truncadas de un solo modelo continuadas, sesiones H2 envenenadas de OpenCode reintentadas.

---

## Índice de especificaciones

Cada spec numerada en `specs/` corresponde a una entrada anterior:

| Spec | Función |
| --- | --- |
| 001 | Auto-roles de orquestación |
| 002 | Auto-block de modelos Combo fallidos |
| 003 | Caché de respuestas automática |
| 004 | Cliente OAuth integrado del MCP Hub |
| 005 | Actualización de Cache v2 |
| 006 | Expansión del Quota tracker |
| 007 | Delegación acotada de agentes |
| 008 | Seguimiento de fallback de cuota |
| 009 | Expansión de fuentes de cuota |
| 010 | Implementación completa de i18n |
| 011 | Model Agents y Delegation unificados |
| 012 | Guardarraíles activos de Delegation v2 |
| 013 | Pestaña Cache y Response Cache v3 |
| 014 | Ámbito de caché cross-provider y global |
| 015 | Caché de peticiones con tools y ancla de prompt |
| 016 | Cache v4 (semántica, reglas de ruta, enmascarado, L2 Redis) |
| 017 | Actualización de modelos de OpenCode |
| 018 | Prechequeo de contexto de Combo |
| 019 | Seguridad de la caché semántica |
| 020 | Pipeline de workflow de agentes |
| 021 | Automatización de workflow desde el chat |
| 022 | Persistencia dual-store |
| 023 | Manejo de errores y resiliencia de Combo |
| 024 | Sincronización automática de modelos de provider |
| 025 | OAuth centralizado del MCP Hub |
| 026 | Mejora de exclusión de Combo |
| 027 | Descarga de almacenamiento híbrido |
| 028 | Mejoras de rendimiento de Code Mode |

---

Traducciones: [`i18n/CHANGES.*.md`](./) — para añadir un idioma, copia `CHANGES.md` a
`i18n/CHANGES.<locale>.md`, tradúcelo y añádelo al selector de arriba.
