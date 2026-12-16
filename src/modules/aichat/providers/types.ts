import type { ModuleCapabilityRuntimeOptions } from '@/capabilities/types.js';
import type { ModuleCapabilityRuntime } from '@/capabilities/runtime.js';
import type Message from '@/message.js';
import type { McpToolRuntimeProvider } from '../mcp-tools.js';
import type { MemoryToolContext } from '../memory/memory-tools.js';
import type { MisskeyToolContext } from '../misskey-tools.js';
import type { AiChat, TimelineContext } from '../types.js';

/**
 * OpenAI 互換プロバイダ実装が必要とするモジュール側の機能。
 * ここを満たせば別プロバイダを追加できる。
 */
export type ProviderContext = {
  log: (message: string) => void;
  isMasterUser: (msg: Message) => boolean;
  /** bot自身のMisskeyユーザーID。返信チェーンの参加者と第三者を区別する。 */
  botUserId?: string;
  /** 設定済み masterUserId と厳密一致するか。高権限のMisskey操作公開判定に使う。 */
  isVerifiedMasterUserId?: (msg: Message) => boolean;
  isYoutubeUrl: (url: string) => boolean;
  collectUrlInfo: (aiChat: AiChat) => Promise<{
    youtubeURLs: string[];
    hasYoutubeUrl: boolean;
    fallbackUrlInfo: string;
  }>;
  formatTimelineContext: (context?: TimelineContext | null) => string;
  /** OpenAI 互換経路で Misskey 操作ツールを使う場合にコンテキストを返す。 */
  getMisskeyTools?: () => MisskeyToolContext | null;
  /** verified master の明示参照用に長期記憶ツールのコンテキストを返す。 */
  getMemoryTools?: () => MemoryToolContext | null;
  /** 自然言語モジュール実行用 capability runtime を返す。無効時は null。 */
  getModuleCapabilityRuntime?: (
    msg: Message,
    options?: ModuleCapabilityRuntimeOptions
  ) => ModuleCapabilityRuntime | null;
  /** 外部MCPサーバーへの接続 manager を返す。未設定時は null。 */
  getMcpToolRuntimeProvider?: () => McpToolRuntimeProvider | null;
};

export type GenTextRuntimeOptions = {
  /** Read-only 区間での生成中断用シグナル */
  abortSignal?: AbortSignal;
  /** ツール呼び出し開始時の通知フック（思考中リアクション用） */
  onToolCallStart?: (toolName: string) => void;
  /** 副作用のあるツール実行直前に呼ばれるフック（COMMITTING昇格用） */
  onWriteToolStart?: () => void;
};
