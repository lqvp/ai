import type 藍 from '@/ai.js';
import type Message from '@/message.js';
import type { OpenaiFunctionParameters } from '@/modules/aichat/types.js';

export type CapabilityRisk =
  | 'read'
  | 'user-state'
  | 'private-write'
  | 'public-write'
  | 'privileged';

export type CapabilityArtifact = {
  id: string;
  filename?: string;
  role?: string;
};

export type CapabilityResult = {
  status: 'ok' | 'error' | 'denied' | 'needs_confirmation' | 'cancelled';
  /** LLMへ返す事実。装飾済みの最終返信文ではなく、結果の正確な内容を書く。 */
  summary: string;
  data?: unknown;
  artifacts?: CapabilityArtifact[];
  /** ライセンス表示など、最終返信へ必ず付けるべき出典。 */
  attributions?: string[];
  createdNoteIds?: string[];
  reaction?: string | null;
};

export type CapabilityExecutionContext = {
  ai: 藍;
  msg: Message;
  isMaster: boolean;
  /** 設定済み masterUserId とローカルユーザーのIDが厳密に一致した場合だけ true。 */
  isVerifiedMasterUserId?: boolean;
  /** 返信チェーンや引用など、第三者本文がモデルコンテキストに含まれる場合 true。 */
  hasThirdPartyContext?: boolean;
  /** masterの明示確認を済ませた保存済み操作を deterministic に実行するときだけ true。 */
  isConfirmedWriteAction?: boolean;
  log: (message: string) => void;
};

export type ModuleCapabilityRuntimeOptions = {
  maxActionsPerTurn?: number;
  /** 指定時はこのriskのcapabilityだけを公開する。 */
  allowedRisks?: CapabilityRisk[];
  /** 返信チェーンや引用など、第三者本文がモデルコンテキストに含まれるか。 */
  hasThirdPartyContext?: boolean;
};

export type ModuleCapability = {
  /** OpenAI tool 名。module_action 形式を推奨する。 */
  name: string;
  moduleName: string;
  description: string;
  examples?: string[];
  parameters: OpenaiFunctionParameters;
  risk: CapabilityRisk;
  masterOnly?: boolean;
  /** true の場合、masterUserId 未設定や username だけの一致では公開しない。 */
  requiresMasterUserId?: boolean;
  publicEffect?: boolean;
  /** 同義な引数を1ターン重複実行から除くための正規化キー。省略時は引数そのもの。 */
  getDedupeKey?: (args: Record<string, unknown>) => unknown;
  execute: (
    args: Record<string, unknown>,
    ctx: CapabilityExecutionContext
  ) => Promise<CapabilityResult>;
};

export type ModuleCapabilityProvider = {
  getModuleCapabilities?: () => ModuleCapability[];
};
