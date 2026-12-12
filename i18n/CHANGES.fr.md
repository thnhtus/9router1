# Journal des modifications — Fonctionnalités locales de 9router1

Journal continu de chaque fonctionnalité construite au-dessus du 9Router d'origine dans ce dépôt.
Les notes de version upstream sont dans [`CHANGELOG.md`](../CHANGELOG.md) ; ce fichier ne consigne que le travail local.
Plus récent en premier, regroupé par date (d'après `git log` + `specs/`).

Légende : `spec` = spécification dans `specs/<NNN>-…/` · `docs` = documentation de conception dans `docs/`

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> Le fichier anglais fait foi. Les traductions dans `i18n/CHANGES.<locale>.md` peuvent être en retard.

---

## 2026-12-12

- **Améliorations de performance de Code Mode** (`spec 028`) — cache d'enregistrement serveur par exécution dans `hubManager.ensureConnected`, concurrence (`MCP_CODE_MODE_MAX_CONCURRENCY`, 4 par défaut) et débit (`MCP_CODE_MODE_RUNS_PER_MIN`, 20 par défaut) configurables. Vérifié : les appels MCP parallèles fonctionnaient déjà ; le coût venait de la lecture de la base à chaque appel, pas du sandbox.
- **Déchargement du stockage hybride vers Supabase REST** (`spec 027`) — dépôts lourds (détails de requête, usage, mémoires…) déplacés vers un backend Supabase REST avec repli SQLite, puis chemin de lecture et repli REST pour les dépôts lourds restants. Choisi dans `src/lib/db/storageBackend.js` (Postgres > Supabase REST > SQLite).
- **Liste des providers** — la liste des providers côté client utilise la taille de page par défaut fixe.

## 2026-12-11

- **Amélioration de l'exclusion de Combo** (`spec 026`) — exclure des modèles par combo ; badge de compte à rebours de bench sur les cartes de combo.
- **Gestion des erreurs et résilience de Combo** (`spec 023`).
- **OAuth centralisé sur le MCP Hub** (`spec 025`) — Hub OAuth est désormais le défaut pour les nouveaux serveurs MCP OAuth, Direct OAuth reste en mode optionnel ; test de connexion par serveur.
- **CommandCode** — liste/synchronisation des modèles depuis le catalogue public, limites de contexte du niveau gratuit épinglées, `maxOutput` annoncé plafonné à 200k (plafond zod de l'upstream).
- **SSE** — déballage des arguments d'outil selon le schéma, timeouts keepAlive du serveur.
- **Build** — imports optionnels `pg` / langgraph marqués `webpackIgnore`.

## 2026-12-10

- **Stratégie Combo Plan–Execute** (`spec 020`) — le mode auto planifie avec le modèle brain avant d'exécuter avec le worker ; le cache de réponses est contourné pour les tours internes planner/worker et `reasoning_content` est extrait.
- **Persistance double-store** (`spec 022`) — état sans état enregistré en base, routage optionnel vers le data-plane Postgres via `DATABASE_URL`.
- **Synchronisation des modèles de provider** (`spec 024`) — bouton « Sync models » par provider.
- **Provider OpenTyphoon** avec des modèles de niveau gratuit.
- **Correctif de la file en direct** — récursion du workflow-selector arrêtée, exécutions pending/agent obsolètes nettoyées.

## 2026-12-09

- **Automatisation de workflow depuis le chat** (`spec 021`) — les workflows sont exposés comme modèles virtuels et déclenchés par un message de chat.
- **CLI Agents** (`spec 020`) — runner `pi` et pipeline multi-étapes modèle + CLI.
- **Pré-contrôle du contexte de Combo** (`spec 018`) — limite de contexte vérifiée avant l'envoi, limites apprises des erreurs 400.
- **Sécurité du cache sémantique** (`spec 019`) — cache isolé par `systemHash`, correction d'un faux positif après un « hi » sans rapport.
- **Auto-réparation SSE** — reprise automatique des réponses tronquées/corrompues et des appels d'outil fuités ; détection de listes de fichiers brutes, de texte entrelacé, de boucles ; plus de tentatives de reprise.
- **Providers** — ajout de Zro, catalogue Ollama rafraîchi, liste OpenCode Free synchronisée avec le catalogue live, transport Vertex AI Express réparé, repli d'environnement `pi` pour les processus enfants.
- **UI d'usage** — onglets du tableau de bord agents intégrés et polis ; mise en page Recent Requests stabilisée.
- **Embeddings** — `encoding_format: float` par défaut omis pour Voyage AI.

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — analyse des économies de prompt cache, portée cross-provider et globale, cache sémantique, L2 Redis, règles de route, masquage de motifs.
- **Delegation v2** (`spec 012`) — garde-fous actifs (nudge de loop-breaker, escalade auto), inspection des commandes shell, hash d'erreur normalisé, triage selon l'intention.
- **Model Agents + Delegation unifiés** (`spec 011`) — corrélation par exécution, vues de détail, UI à onglets, table de scan et trace d'outils avec `callId`/mode/action/`errorHash`.
- **Extension du Quota tracker** (`spec 006`–`009`) — suivi du repli de quota, budgets par connexion, spécifications d'extension des sources.
- **BytePlus** — endpoint `/api/v3` et catalogue de modèles live.

## 2026-12-07

- **Response Cache v2** (`spec 005`) — rejeu en streaming, L2 SQLite, singleflight, en-têtes de contrôle du cache, statistiques de tokens/coût économisés, stabilité du prompt cache.
- **Messages d'erreur** — message JSON échappé de l'upstream déballé via `extractUpstreamMessage`.
- **Kado** reçoit un `safety_identifier` stable pour les clés commerciales.

## 2026-12-06

- **Cache de réponses** (`spec 003`) — opt-in, fail-open, avec une suite Vitest.
- **Auto-block de Combo** (`spec 002`) — bench des membres en échec par type d'erreur, ordre fallbackPool, restauration de santé en 1 clic, événements d'audit sur 30 jours.
- **Client OAuth 2.1 du MCP Hub** (`spec 004`) pour Code Mode.
- **Code Mode** initial : sandbox QuickJS WASM en processus enfant avec support TypeScript.
- **Résilience de Combo** — bascule des modèles dépréciés (410 `ModelDeprecated`), suppression des system-reminders fuités, bascule quand le contexte du harness est renvoyé.

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — hub centralisé, `~/.agents/skills` comme unique store canonique, synchronisation de symlinks vers tous les harness, profils, détection de skills en double, adaptateur MCP `9router-skills`.
- **Code Mode M2** (`docs/code-mode/`) — `run_code` en sandbox, auth upstream déléguée, rapport de ressources et surfaces d'API, SDK `@9router/code-mode-client`.
- **Auto-rôles d'orchestration** (`spec 001`) — rôles des modèles dérivés des stats puis assignés à l'orchestration du combo.

## 2026-11-28 → 2026-12-02

- **Model Agents** suivi temps réel par requête dans le graphe d'agents, suivi automatique des vraies requêtes de chat.
- **Prompt Instructions** page de gestion dédiée avec attribution des requêtes par instruction.
- **Web Fetch & Search** provider dans le tableau de bord ; audit des réponses du web mirror.
- **Gemini Web** provider avec gestion native des réponses, convertisseurs de format, navigateur via proxy, chaîne de repli contexte + juge.
- **Copilot** liste de modèles live bridée par l'entitlement du compte.
- **Token saver** replie les anciens tours d'historique quand le prompt dépasse le budget de contexte.
- **Open-SSE services** mis à jour (détection et normalisation de wall, repli de quota, failover sur réponse vide).
- Correctifs : budget key-limit lu depuis la clé utilisée, ids de modèle nuls protégés dans `/v1/models`, `function_call_output` orphelins supprimés, réponses tronquées d'un seul modèle reprises, sessions H2 empoisonnées d'OpenCode retentées.

---

## Index des spécifications

Chaque spec numérotée de `specs/` correspond à une entrée ci-dessus :

| Spec | Fonctionnalité |
| --- | --- |
| 001 | Auto-rôles d'orchestration |
| 002 | Auto-block des modèles Combo en échec |
| 003 | Cache de réponses automatique |
| 004 | Client OAuth intégré du MCP Hub |
| 005 | Mise à niveau Cache v2 |
| 006 | Extension du Quota tracker |
| 007 | Délégation d'agents bornée |
| 008 | Suivi du repli de quota |
| 009 | Extension des sources de quota |
| 010 | Implémentation complète de l'i18n |
| 011 | Model Agents et Delegation unifiés |
| 012 | Garde-fous actifs de Delegation v2 |
| 013 | Onglet Cache et Response Cache v3 |
| 014 | Portée de cache cross-provider et globale |
| 015 | Cache des requêtes avec tools et ancre de prompt |
| 016 | Cache v4 (sémantique, règles de route, masquage, L2 Redis) |
| 017 | Rafraîchissement des modèles OpenCode |
| 018 | Pré-contrôle du contexte de Combo |
| 019 | Sécurité du cache sémantique |
| 020 | Pipeline de workflow d'agents |
| 021 | Automatisation de workflow depuis le chat |
| 022 | Persistance double-store |
| 023 | Gestion des erreurs et résilience de Combo |
| 024 | Synchronisation auto des modèles de provider |
| 025 | OAuth centralisé du MCP Hub |
| 026 | Amélioration de l'exclusion de Combo |
| 027 | Déchargement du stockage hybride |
| 028 | Améliorations de performance de Code Mode |

---

Traductions : [`i18n/CHANGES.*.md`](./) — pour ajouter une langue, copiez `CHANGES.md` vers
`i18n/CHANGES.<locale>.md`, traduisez-le et ajoutez-la au sélecteur ci-dessus.
