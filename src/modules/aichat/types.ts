/**
 * aichat モジュールの型定義。
 */

export type ChatHistoryItem = {
  role: string;
  content: string;
  /** 発言者のMisskeyユーザーID。長期記憶抽出時の帰属判定に使う。 */
  speakerUserId?: string;
  /** 引用など、会話相手本人の発言ではない参考文脈か */
  contextOnly?: boolean;
  /** 発言を履歴へ追加した時刻(ms) */
  at?: number;
  /** LLMにだけ見せる、発言の配送経路に関するシステム補足 */
  systemNote?: string;
};

/** 投稿文脈として保持するノート情報（プロンプトでは text のみ使用） */
export type TimelineContextNote = {
  text?: string | null;
  /** 返信チェーンの著者。第三者文脈の判定にだけ使い、プロンプトへは出さない。 */
  userId?: string;
};

export type TimelineContext = {
  before?: TimelineContextNote[];
  after?: TimelineContextNote[];
  /** メンション/返信が属する返信チェーンの祖先ノート */
  replyChain?: TimelineContextNote[];
  /** 会話相手の最近のノート */
  userRecent?: TimelineContextNote[];
};

export type Base64File = {
  type: string;
  base64: string;
  url?: string;
};

export type AiChat = {
  question: string;
  prompt: string;
  api: string;
  key: string;
  fromMention: boolean;
  friendName?: string;
  grounding?: boolean;
  history?: ChatHistoryItem[];
  timelineContext?: TimelineContext;
  /** PLAYBOOK.md から読み込んだ交流ルール */
  playbookText?: string;
  /** 好感度ティアと隔離された1行メモ */
  affinityContext?: string;
  /** provenance付きのユーザープロフィール要約と関連memory */
  memoryContext?: string;
  /** Web検索・URLコンテキストツールをこのターンで許可するか */
  allowWebTools?: boolean;
  /** [[IGNORE]] / [[REACT_ONLY]] センチネル出力を許可するか */
  allowSentinels?: boolean;
  /** このターンの発言が割り込み等の特殊経路で届いた場合のシステム補足 */
  turnNotice?: string;
};

export type ApiErrorResponse = {
  error: true;
  errorCode: number | null;
  errorMessage: string | null;
};

export type ProviderTextSuccess = {
  text: string;
  metadataSuffix: string;
  /** module capability が生成した Drive file 等の返信添付物 */
  attachments?: { id: string; filename?: string; role?: string }[];
};

export type ProviderDetailedResponse =
  | ProviderTextSuccess
  | ApiErrorResponse
  | null;

export type AiTextResponse = string | ApiErrorResponse | null;

// OpenAI API互換の型定義
export type OpenaiContentPart = {
  type: string;
  text?: string;
  image_url?: { url: string };
};

export type OpenaiSystemOrUserMessage = {
  role: 'system' | 'user';
  content: string | OpenaiContentPart[];
};

export type OpenaiToolCall = {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
};

export type OpenaiAssistantMessage = {
  role: 'assistant';
  content: string | null | OpenaiContentPart[];
  tool_calls?: OpenaiToolCall[];
};

export type OpenaiToolMessage = {
  role: 'tool';
  tool_call_id: string;
  content: string;
};

export type OpenaiMessage =
  | OpenaiSystemOrUserMessage
  | OpenaiAssistantMessage
  | OpenaiToolMessage;

export type OpenaiFunctionParameters = {
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
};

export type OpenaiFunctionTool = {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: OpenaiFunctionParameters;
  };
};

export type OpenaiToolChoice =
  | 'auto'
  | 'none'
  | { type: 'function'; function: { name: string } };

export type OpenaiOptions = {
  model: string;
  messages: OpenaiMessage[];
  temperature?: number;
  max_tokens?: number;
  tools?: OpenaiFunctionTool[];
  tool_choice?: OpenaiToolChoice;
};

export type UrlPreview = {
  title: string;
  icon: string;
  description: string;
  thumbnail: string;
  player: {
    url: string;
    width: number;
    height: number;
    allow: [];
  };
  sitename: string;
  sensitive: boolean;
  activityPub: string;
  url: string;
};
