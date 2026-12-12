# 変更履歴 — 9router1 ローカル機能

上流の 9Router に加えてこのリポジトリで実装したすべての機能を記録します。上流のリリースノートは [`CHANGELOG.md`](../CHANGELOG.md) にあり、このファイルはローカルの作業だけを記録します。
新しい順、日付ごとにグループ化（`git log` + `specs/` から）。

凡例: `spec` = `specs/<NNN>-…/` の機能仕様 · `docs` = `docs/` の設計ドキュメント

[English](../CHANGES.md) • [Tiếng Việt](./CHANGES.vi.md) • [中文](./CHANGES.zh-CN.md) • [日本語](./CHANGES.ja-JP.md) • [Português (Brasil)](./CHANGES.pt-BR.md) • [Русский](./CHANGES.ru.md) • [ไทย](./CHANGES.th.md) • [فارسی](./CHANGES.fa_IR.md) • [Indonesia](./CHANGES.id-ID.md) • [Español](./CHANGES.es.md) • [Français](./CHANGES.fr.md)

> 英語版が正典です。翻訳は `i18n/CHANGES.<locale>.md` にあるベストエフォートのミラーで、遅れることがあります。

---

## 2026-12-12

- **Code Mode パフォーマンス改善** (`spec 028`) — `hubManager.ensureConnected` にラン単位のサーバーレコードキャッシュ、並列数（`MCP_CODE_MODE_MAX_CONCURRENCY`、既定 4）とレート（`MCP_CODE_MODE_RUNS_PER_MIN`、既定 20）を設定可能に。並列 MCP 呼び出しは元々動作していましたが、コストはサンドボックスではなく呼び出しごとの DB 読み込みにありました。
- **ハイブリッドストレージを Supabase REST へオフロード** (`spec 027`) — 重いリポジトリ（リクエスト詳細、使用量、メモリ…）を Supabase REST バックエンドへ移し SQLite フォールバックを維持、残りの重いリポジトリに読み取りパスと REST フォールバックを追加。バックエンドは `src/lib/db/storageBackend.js` で選択（Postgres > Supabase REST > SQLite）。
- **プロバイダー一覧** — クライアント側のプロバイダー一覧は固定の既定ページサイズを使用。

## 2026-12-11

- **Combo 除外の強化** (`spec 026`) — Combo ごとにモデルを除外；Combo カードに bench カウントダウンバッジ。
- **Combo のエラー処理と耐障害性** (`spec 023`)。
- **MCP Hub の OAuth 集中化** (`spec 025`) — 新規 OAuth MCP サーバーは Hub OAuth が既定、Direct OAuth はオプトインとして維持；サーバーごとの接続テスト。
- **CommandCode** — 公開カタログからモデルを一覧/同期、無料枠のコンテキスト上限を固定、公開する `maxOutput` を 200k に制限（上流の zod 上限）。
- **SSE** — スキーマに基づくツール引数の展開、サーバー側 keepAlive タイムアウト。
- **ビルド** — オプションの `pg` / langgraph インポートを `webpackIgnore` に。

## 2026-12-10

- **Combo の Plan–Execute 戦略** (`spec 020`) — auto モードは brain モデルで計画してから worker で実行；内部の planner/worker ターンはレスポンスキャッシュを迂回し `reasoning_content` を抽出。
- **デュアルストア永続化** (`spec 022`) — ステートレスな状態を DB に保存、`DATABASE_URL` で任意の Postgres データプレーンへルーティング。
- **プロバイダーのモデル同期** (`spec 024`) — プロバイダーごとの「モデルを同期」ボタン。
- **OpenTyphoon** プロバイダーと無料枠モデル。
- **ライブキューの修正** — workflow-selector の再帰を停止、古い pending/agent ランを掃除。

## 2026-12-09

- **チャット駆動のワークフロー自動化** (`spec 021`) — ワークフローを仮想モデルとして公開し、チャットメッセージからトリガー。
- **CLI Agents** (`spec 020`) — `pi` ランナーとマルチステップの model + CLI ワークフローパイプライン。
- **Combo のコンテキスト上限プリチェック** (`spec 018`) — ディスパッチ前にコンテキスト上限を確認し、400 エラーから上限を学習。
- **セマンティックキャッシュの安全性** (`spec 019`) — `systemHash` でキャッシュを分離、無関係な「hi」の誤ヒットを修正。
- **SSE 自己修復** — 途切れた/壊れた応答やリークしたツール呼び出しを自動継続；素のファイル一覧、交互テキスト、ループを検出；継続回数を増加。
- **プロバイダー** — Zro を追加、Ollama カタログを更新、OpenCode Free の一覧をライブカタログと同期、Vertex AI Express の転送を修正、子プロセスに `pi` 環境フォールバック。
- **使用量 UI** — agents ダッシュボードのタブを統合・調整；Recent Requests のレイアウトを安定化。
- **Embeddings** — Voyage AI で既定の `encoding_format: float` を省略。

## 2026-12-08

- **Response Cache v3/v4** (`spec 013`–`016`) — プロンプトキャッシュ節約の分析、クロスプロバイダー/グローバルスコープ、セマンティックキャッシュ、Redis L2、ルートルール、パターンマスキング。
- **Delegation v2** (`spec 012`) — アクティブなガードレール（ループブレーカーのナッジ、自動エスカレーション）、シェルコマンド検査、正規化したエラーハッシュ、意図に基づくトリアージ。
- **Model Agents と Delegation の統合** (`spec 011`) — ラン相関、詳細ビュー、タブ UI、`callId`/mode/action/`errorHash` 付きのスキャンテーブルとツールトレース。
- **Quota tracker 拡張** (`spec 006`–`009`) — クォータフォールバック追跡、接続ごとの予算、ソース拡張仕様。
- **BytePlus** — `/api/v3` エンドポイントとライブモデルカタログ。

## 2026-12-07

- **Response Cache v2** (`spec 005`) — ストリーミング再送、SQLite L2、singleflight、キャッシュ制御ヘッダー、節約トークン/コスト、プロンプトキャッシュの安定性。
- **エラーメッセージ** — エスケープされた上流 JSON メッセージを `extractUpstreamMessage` で展開。
- **Kado** は商用キーに安定した `safety_identifier` を設定。

## 2026-12-06

- **レスポンスキャッシュ** (`spec 003`) — オプトイン、fail-open、Vitest スイート付き。
- **Combo 自動ブロック** (`spec 002`) — エラー種別ごとに失敗メンバーを bench、fallbackPool の並び替え、ワンクリックでのヘルス復元、30 日間の監査イベント。
- **MCP Hub OAuth 2.1 クライアント** (`spec 004`)（Code Mode 用）。
- **Code Mode** 初版：子プロセスで QuickJS WASM サンドボックス、TypeScript 対応。
- **Combo の耐障害性** — 非推奨モデル（410 `ModelDeprecated`）のフェイルオーバー、リークした system-reminder の除去、harness コンテキストのエコーでのフェイルオーバー。

## 2026-12-03 → 2026-12-05

- **Skills Hub** (`docs/skills-hub/`) — 中央ハブ、`~/.agents/skills` を唯一の正典ストアに、全 harness へのシンボリックリンク同期、プロファイル、重複スキル検出、`9router-skills` MCP アダプター。
- **Code Mode M2** (`docs/code-mode/`) — サンドボックスの `run_code`、委任上流認証、リソース報告と API サーフェス、`@9router/code-mode-client` SDK。
- **オーケストレーションの自動ロール** (`spec 001`) — 統計からモデルの役割を自動導出し Combo オーケストレーションへ割り当て。

## 2026-11-28 → 2026-12-02

- **Model Agents** エージェントグラフでリクエストごとのリアルタイム追跡、実際のチャットリクエストを自動追跡。
- **Prompt Instructions** 独立した管理ページ、指示ごとのリクエスト帰属。
- **Web Fetch & Search** ダッシュボードのプロバイダー；web mirror の応答を監査。
- **Gemini Web** プロバイダー：ネイティブ応答処理、フォーマット変換、プロキシ経由のブラウザー、コンテキスト + ジャッジのフォールバックチェーン。
- **Copilot** ライブモデル一覧をアカウントの権利で制限。
- **Token saver** プロンプトがコンテキスト予算を超えるとき古い履歴ターンを畳み込む。
- **Open-SSE services** 更新（wall 検出と正規化、クォータフォールバック、空応答フェイルオーバー）。
- 修正：key-limit の予算は使用中の key から読む、`/v1/models` の null モデル id を防御、孤立した `function_call_output` を除去、切り詰められた単一モデル応答を自動継続、OpenCode の毒された H2 セッションを再試行。

---

## 機能仕様インデックス

`specs/` の各番号付き仕様は上記のいずれかのエントリに対応します：

| Spec | 機能 |
| --- | --- |
| 001 | オーケストレーション自動ロール |
| 002 | Combo の失敗モデル自動ブロック |
| 003 | 自動レスポンスキャッシュ |
| 004 | 組み込み MCP Hub OAuth クライアント |
| 005 | キャッシュ v2 アップグレード |
| 006 | Quota tracker 拡張 |
| 007 | 有界エージェント委任 |
| 008 | クォータフォールバック追跡 |
| 009 | クォータソース拡張 |
| 010 | i18n 完全実装 |
| 011 | Model Agents と Delegation の統合 |
| 012 | Delegation v2 アクティブガードレール |
| 013 | キャッシュタブとレスポンスキャッシュ v3 |
| 014 | クロスプロバイダー/グローバルキャッシュスコープ |
| 015 | ツールリクエストキャッシュとプロンプトアンカー |
| 016 | キャッシュ v4（セマンティック、ルートルール、マスキング、Redis L2） |
| 017 | OpenCode モデル更新 |
| 018 | Combo のコンテキスト上限プリチェック |
| 019 | セマンティックキャッシュの安全性 |
| 020 | エージェントワークフローパイプライン |
| 021 | チャット駆動ワークフロー自動化 |
| 022 | デュアルストア永続化 |
| 023 | Combo のエラー処理と耐障害性 |
| 024 | プロバイダーモデル自動同期 |
| 025 | MCP Hub 集中 OAuth |
| 026 | Combo 除外の強化 |
| 027 | ハイブリッドストレージオフロード |
| 028 | Code Mode パフォーマンス改善 |

---

翻訳: [`i18n/CHANGES.*.md`](./) — 言語を追加するには `CHANGES.md` を
`i18n/CHANGES.<locale>.md` にコピーし、翻訳して上のスイッチャーに追加してください。
