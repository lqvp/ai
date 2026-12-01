# config v2 移行ガイド

config v2 は v1 と互換性がありません。`config.toml` は `configVersion = 2` を必須とし、v1 のトップレベルキーが残っている場合は起動時にエラーで停止します。

## 移行の基本

1. 先頭に `configVersion = 2` を追加する
2. サーバー接続・bot 本体の設定を `[core]` へ移す
3. 機能フラグを `[features]`、投稿設定を `[posting]` へ移す
4. LLM プロバイダー設定を `[llm]` / `[llm.openai]` / `[llm.gemini]` へ移す
5. aichat 関連機能を `[aichat]` 配下へ集約する
6. 外部サービス連携を `[integrations]` 配下へ集約する

完全な記述例は [example.config.toml](../example.config.toml) を参照してください。

## キー対応表

| v1 | v2 |
| --- | --- |
| `host` | `core.host` |
| `i` | `core.token` |
| `serverName` | `core.serverName` |
| `aiName` | `core.aiName` |
| `master` | `core.master` |
| `masterUserId` | `core.masterUserId` |
| `memoryDir` | `core.memoryDir` |
| `userAgent.http` | `core.userAgent.http` |
| `userAgent.websocket` | `core.userAgent.websocket` |
| `keywordEnabled` | `features.keyword` |
| `reversiEnabled` | `features.reversi` |
| `notingEnabled` | `features.noting` |
| `chartEnabled` | `features.chart` |
| `timeSignalEnabled` | `features.timeSignal` |
| `serverMonitoring` | `features.serverMonitoring` |
| `checkEmojisEnabled` | `features.checkEmojis` |
| `checkEmojisAtOnce` | `features.checkEmojisAtOnce` |
| `mazeEnable` | `features.maze` |
| `pollEnable` | `features.poll` |
| `postNotPublic` | `posting.forceNonPublic` |
| `defaultVisibility` | `posting.defaultVisibility` |
| `followAllowedHosts` | `follow.allowedHosts` |
| `followExcludeInstances` | `follow.excludeInstances` |
| `mecab` | `mecab.path` |
| `mecabDic` | `mecab.dictionaryPath` |
| `weatherAutoNotePref` | `weather.autoNotePref` |
| `weatherAutoNoteHour` | `weather.autoNoteHour` |
| `aiProvider.provider` | `llm.provider` |
| `aiProvider.openai.*` | `llm.openai.*` |
| `gemini.enabled` | `llm.gemini.enabled` |
| `gemini.apiKey` | `llm.gemini.apiKey` |
| `gemini.model` | `llm.gemini.model` |
| `gemini.thinkingBudget` | `llm.gemini.thinkingBudget` |
| `aichat.llmBudget.*` | `llm.budget.*` |
| `exa.tool.maxRounds` / `jina.tool.maxRounds` | `aichat.tools.maxRounds` |
| `aichat.misskeyTools.*` | `aichat.tools.misskey.*` |
| `gemini.autoNote.*` | `aichat.autoNote.*` |
| `gemini.randomTalk.*` | `aichat.randomTalk.*` |
| `gemini.chat.*` | `aichat.chat.*` |
| `jina.*` | `integrations.jina.*` |
| `exa.*` | `integrations.exa.*` |
| `imagen.*` | `integrations.imagen.*` |
| `veo.*` | `integrations.veo.*` |

## tool calling の maxRounds

v1 では tool calling のラウンド上限が `[exa.tool]` または `[jina.tool]` にあり、両方ある場合は `exa` が優先されていました。v2 ではプロバイダーに関係なく次の1箇所だけを使います。

```toml
[aichat.tools]
maxRounds = 6
```

`maxRounds` は Misskey ツール・Web 検索ツールをまたいだ、1回の生成で許可する tool calling ラウンド数です。

## 移行時の注意

- v1 のトップレベルキーを残したままだと起動しません。エラーメッセージに従って v2 側へ移してください。
- `[aichat.episodeMemory]` など撤去済みの PR #511 系キーは起動を停止しませんが、警告が出ます。使用されていないため削除してください。
- config 差し替え後は bot の再起動が必要です。
- 本番の Docker Compose 運用では、config を v2 へ移行するまで新しい image に更新しないでください。
