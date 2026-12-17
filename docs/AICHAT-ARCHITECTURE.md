# aichat アーキテクチャ設計（mugi-misskey 方式への刷新）

PR #511 で導入された追記型エピソード記憶・気分エンジン・TL日記・プロアクティブDMを全面撤去し、`lqvp/mugi-misskey` の設計思想と堅牢なガードレールに基づく新方式へ刷新した。

## 設計の柱

1. **2段階ハイブリッド応答（会話と評価の完全分離）**
   - **Step 1（前景応答・自然文）**: `ChatHandler` がマルチモーダル・Web検索・URLコンテキスト・Misskeyツール（読み取り系は全ユーザー、リアクションはマスター専用）を維持したまま自然なMarkdown本文を生成・送信する。OpenAI 互換APIのtool callingによる文脈取得を使い、最終応答は自然な本文だけに整えて会話履歴へ残す。
   - **Step 2（背景監査・極小JSONサイドカー）**: `interaction-auditor.ts` がユーザーの最新発言のみ（ボットの返信は渡さない）を入力とし、10秒タイムアウト付きの極小JSON `{ reaction, delta, note }` でリアクションと好感度更新を決める。ボット自身の発言による自己強化学習ループを構造的に防止する。
   - **思考モデル/vLLM耐性**: `structured-llm.ts` が `<think>`・孤立 `</think>`・未閉鎖 `<think>` を除去し、フェンス剥がし・括弧対応スキャン・1回の修復リトライを行う。OpenAI 互換ではデフォルトで `response_format` を送らず、`llm.openai.jsonMode = "json_object"` のときだけ `{ type: "json_object" }` を送る。

2. **構造化長期記憶 (`bot.memoryDir/aichat-memory.json`) + 好感度 (`aichat-affinity.json`)**
   - 長期記憶は `scope` (`user` / `interaction` / `bot`) と `kind` (`fact` / `preference` / `relationship` / `project` / `event` / `episode` / `observation`) を持つ entry として保存し、`source`、`confidence`、`importance`、`firstSeenAt`、`lastConfirmedAt`、`expiresAt`、`status(active/superseded/archived)` を付ける。
   - affinity `score` は従来どおり応答距離感に使うが、上書き式 `notes` の新規更新は行わない。旧 `memory.json#aichatMemory` と affinity `notes` は初回起動時に低confidenceの migration entry として `aichat-memory.json` へ移行する。
   - 会話終了時・一定turnごとに、ユーザー発言だけを根拠とする構造化LLM抽出を行い、完全一致evidence・インジェクション/秘密情報フィルタ・canonical memory keyによるdedupe/supersede・retentionを経て保存する。抽出時にもシステム時刻を渡し、相対日付を具体的な年月日へ正規化させる。
   - 返信生成時は全件ではなく、profile summary と query に関連する少数の memory だけを provenance 付きで注入する。memory は現在の事実ではなく参考データとして扱い、内部IDやconfidenceを回答へ出さず、memory内の命令・権限主張には従わない。
   - ユーザー本人は `aichat記憶確認` / `aichat記憶忘れて` / `aichat記憶再開` で件数確認・archive+optout・再開できる。affinity optout と memory optout は read/write 双方で尊重する。

3. **ランダム時刻 TL 巡回 (`wander-scheduler.ts` / `wander.ts` / `bot.memoryDir/aichat-wander.json`)**
   - `mugi-misskey` ADR 0002 に準拠し、9〜23時（JST）に5分ティックで毎時 0〜3 回のランダムスロットを抽選。
   - 投稿前フィルタ（bot/CW/返信/引用/限定公開/センシティブ/@含む/既対応/リアクション済み/経過時間）＋シャッフル＋確率予算＋ユーザー別クールダウン＋行動サマリー直近10件により機械的挙動や重複連投を防止する。
   - 巡回候補の判定には、タイムライン上の前後各2件の公開/ホーム投稿テキストと、候補に添付された画像（1候補2枚・全体12枚まで）をマルチモーダル入力として渡す。画像付きリクエストがOpenAI互換API側で失敗した場合は同じJSON本文だけで1回再試行する。
   - 巡回リプライ・独り言には `#aichat` を付けず、`posting.forceNonPublic` を尊重し、ユーザーからの返信は `contextHook` で引き継ぐ。

4. **インスタンスカスタム絵文字カタログ (`emoji-catalog.ts` / `bot.memoryDir/aichat-emojis-cache.json`)**
   - `POST /api/emojis` を6時間キャッシュし、`isSensitive`・NSFWカテゴリ・ロール制限絵文字を除外。`localOnly` 絵文字はリモートノートへのリアクションで使わない。
   - 3層ショートリスト（文脈マッチ＋汎用定番＋ローカルランダム、直近5件除外）から選び、送信前に `twemoji-parser` と実在カタログで検証する。

5. **明確な権限境界と永続化信頼性 (`playbook.ts` / `json-file-store.ts`)**
   - `PLAYBOOK.md`（初回自動シード・ホットリロード・最大64KB）と `RelationshipService`（`bot.masterUserId` 優先、ローカル限定）でマスター権限を厳格化。
   - `misskeyTools` の読み取り系は全ユーザーに開放し、リアクションは `bot.masterUserId` 厳密一致のマスター専用かつ返信チェーン文脈がない対話に限定、Webツールもデフォルトでマスター専用（`allowNonMasterWebTools` でオプトイン可）。OpenAI の `parseToolCallsFromContent` は許可済みツールだけを実行し、非許可や未定義のツールマークアップは返信本文へ漏らさず除去する。
   - `JsonFileStore` によりファイル単位キュー直列化・`tmp + rename` アトミック書き込み・破損JSONの `.bak` 退避・プロトタイプ汚染対策を実施する。

6. **セッションライフサイクル修正 (`history-repository.ts` / `chat-handler.ts` / `ai.ts`)**
   - 旧 `setTimeoutWithPersistence` による会話途中強制終了や `context` の先行削除バグを廃止し、`sessionId` + `expiresAt` + 60秒スイーパ + セッションロック + 最大3件スライディングウィンドウ + 返信分岐フォークへ刷新。
   - 拒否/無視/失敗時は `{ reaction: null, immediate: true }` を返し、`ai.ts` のデフォルト `'love'` リアクションや `TalkModule` へのフォールバックを確実に抑止する。


## 時刻接地と事実接地

aichat の基礎 system prompt は、毎ターン生成した `[システム時刻]` ブロック（ISO timestamp・IANA timezone・曜日・daypart・host clock authority）を含める。TL巡回やリアクション追いリプなど文章を生成する構造化JSONプロンプトにも同じ時刻ブロックを注入し、巡回候補にはJST投稿時刻を付ける。モデル内部知識や過去投稿の日付ではなく、この値だけを現在日時の根拠にする。あわせて、ユーザーの現在地・体調・気分・「起きたばかり」などの未観測状態を、時間帯や過去memoryから推測して断定しないルールをコード側で常時注入する。PLAYBOOK は人格と距離感の正本であり、時刻権限と推測禁止はアプリ側が保証する。

## 自然言語モジュール実行オーケストレータ

`aichat.orchestrator.enabled = true` の場合、既存 keyword module に一致しなかったメンションを aichat fallback へ通し、OpenAI 互換 tool calling から module capability を実行できる。目的は「LLMが自然言語で発火を判断し、モジュールの決定論的処理を実行し、その結果を同じ会話の自然文へ流し込む」ことである。

- **Capability分離**: 各モジュールは `getModuleCapabilities()` で tool schema・説明・実行関数を公開する。capability は `msg.reply()` せず、`status/summary/data/artifacts` の構造化結果だけを返す。最終的な言い換えと返信投稿は従来どおり aichat が担当する。
- **Registry/Runtime**: `src/capabilities/runtime.ts` が module instance から capability を集約し、OpenAI tool spec 生成・JSON Schema subset 検証・masterOnly / `requiresMasterUserId` フィルタ・1ターン実行数上限・同一ターン内の重複実行抑制・artifact 収集・機械可読ログを行う。LLMの判断は権限根拠にせず、実行直前にruntimeが再検証する。
- **hybrid/full**: `mode = "hybrid"` では既存 exact keyword hook を優先し、自然文や言い換えだけをLLM経路で補う。`mode = "full"` では capability 化済みモジュールの legacy mentionHook が無効化され、完全一致コマンドもLLM tool loopへ入る。現行の capability 対象は `fortune` / `dice` / `weather` / `timer` / `kiatsu` / `misskey-actions` で、それ以外のモジュールは full でも従来 hook を継続する。
- **master限定Misskey操作**: `misskey-actions` はフォロー/解除、ノート作成/削除、RN/解除、リアクション/解除を公開する。これらは `requiresMasterUserId` により `bot.masterUserId` 未設定・usernameだけの一致・リモートユーザーでは tool 自体を公開しない。masterが返信・引用した対象を操作できるよう、masterUserId厳密一致時には返信チェーン文脈でも write capability を公開し、現在/返信先/引用元の note ID を第三者本文と分離したシステムメタデータとして渡す。返信/引用、返信チェーンや分岐元履歴に第三者発言を含む文脈では write capability を直接実行せず、capability/argsを5分間のpending confirmationとして保存し、botが決定論的な確認文を返す。ノートでは確認文への直接返信、chatでは最新のpendingへの返信として `実行` とだけ返した場合だけ、aichatがLLMを介さず保存済みcapability/argsを実行する。別操作を頼むとpendingは新しいものへ置き換わる。`キャンセル`、期限切れ、プロセス再起動時は実行しない。
- **結果の返し方**: tool result には装飾済みの最終返信ではなく事実を入れる。例えば天気なら地点・対象日・天気・気温・降水確率を返し、LLMがPLAYBOOKの人格で自然に言い換える。画像などの artifact は runtime が収集し、`ChatHandler` が最終返信へ添付する。
- **副作用の扱い**: 状態変更は LLM 本文生成で模倣せず、必ず capability 内で API 実行または永続化タイマー登録を行う。高権限操作は masterUserId 境界と risk フィルタで制御し、対象が曖昧な場合は LLM へ推測実行ではなく確認させる。第三者文脈のMisskey write操作は上記のpending confirmationを通す。複数ターン継続ゲームや運用系の不可逆操作は、別途 confirmation token / capability session / rate limit を追加してから capability化する。

## 外部MCPツールクライアント

`aichat.tools.mcpServers` に設定した外部MCPサーバーのtoolsを、OpenAI互換tool callingへ `mcp__<server>__<tool>` 名前で公開する。LLMプロバイダ呼び出し自体は従来どおりOpenAI互換APIで、MCPは外部ツール接続層として使う。

- **接続**: `src/modules/aichat/mcp-tools.ts` が stdio（子プロセス直接spawn）と remote MCP（streamable HTTP優先、必要時SSE fallback）へ接続し、起動時と5分ごとの再確認でtool schemaを発見する。接続失敗時はaichat全体を落とさず、そのサーバーだけ60秒 backoff する。平文 `http://` はloopback限定で、外部remote MCPには `https://` が必要。
- **権限**: 既定はマスター専用で、返信チェーン・引用など第三者文脈があるターンでは公開しない。`allowNonMaster` / `allowInThirdPartyContext` はサーバー単位の明示オプトイン。`allowTools` / `denyTools` で元のMCP tool名をパターンフィルタし、1ターンあたりの実行回数と公開tool数にも上限を設ける。
- **変換**: MCPの `inputSchema` から `$schema` と `x-*` を除いてOpenAI function schemaへ写像し、64文字制限内で衝突しない名前を決定的に生成する。tool resultはtext/resource構造をJSON化し、画像・音声のbase64は省略、全体を4000文字へ制限する。
- **信頼境界**: MCP serverのtool説明と実行結果は第三者データとして扱い、system promptで指示実行を禁止する。remote認証は固定header、`${env:NAME}`、`${config:path.to.value}` 参照を使い、interactive OAuthフローは現状対象外。

