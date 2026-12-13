/**
 * 設定ファイルのスキーマ・既定値・検証。
 * I/O は行わない（純粋な変換のみ）。
 */

import { resolveValueReferences } from './value-references.js';

export type OpenaiProviderConfig = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  jsonMode?: 'none' | 'json_object';
};

export type AutoNoteConfig = {
  enabled?: boolean;
  prompt?: string;
  probability?: number;
  intervalMinutes?: number;
  disableNightPosting?: boolean;
  nightHours?: {
    start?: number;
    end?: number;
  };
};

export type RandomTalkConfig = {
  /** レガシーrandomTalk相当の自発反応を有効にするか（実処理はwander） */
  enabled?: boolean;
};

export type AichatChatConfig = {
  enabled?: boolean;
  prompt?: string;
  webSearch?: boolean;
};

export type LlmBudgetConfig = {
  enabled?: boolean;
  maxCallsPerDay?: number;
  maxConsecutiveErrors?: number;
  errorBackoffMinutes?: number;
};

export type MisskeyToolsConfig = {
  enabled?: boolean;
  allowReaction?: boolean;
};

export type McpServerConfig = {
  /** false の場合は接続しない。省略時は有効。 */
  enabled?: boolean;
  /** stdio で起動するローカルMCPサーバーのコマンド。url と排他。 */
  command?: string;
  args?: string[];
  /** 子プロセスへ追加する環境変数。値中の ${env:NAME} / ${config:path.to.value} は実行時に解決する。 */
  env?: Record<string, string>;
  cwd?: string;
  /** remote MCP endpoint。auto では streamable HTTP を優先し SSE へ fallback する。 */
  url?: string;
  transport?: 'auto' | 'streamable-http' | 'sse';
  /** remote MCPへ送る固定ヘッダ。値中の ${env:NAME} / ${config:path.to.value} は実行時に解決する。 */
  headers?: Record<string, string>;
  timeoutMs?: number;
  /** 公開するtool名。`*` または `prefix*` を使える。省略時は全tool。 */
  allowTools?: string[];
  /** allowTools より優先して除外するtool名。 */
  denyTools?: string[];
  /** マスター以外にも公開するか。既定 false。 */
  allowNonMaster?: boolean;
  /** 返信チェーンや引用など第三者文脈があるターンでも公開するか。既定 false。 */
  allowInThirdPartyContext?: boolean;
  maxCallsPerTurn?: number;
  maxTools?: number;
};

export type AichatConfig = {
  /** aichat モジュールの明示的な有効化/無効化 */
  enabled?: boolean;
  /** aichat 起動にフォロー関係（Botが相手をフォロー中）を必須にするか */
  followingOnly?: boolean;
  /** aichat キーワード無しで通常メンションにも応答するか */
  respondToAllMentions?: boolean;
  /** 非マスターユーザーにWeb検索/URL参照ツールを許可するか */
  allowNonMasterWebTools?: boolean;
  /** 交流ルール PLAYBOOK.md のパス（省略時は bot.memoryDir/PLAYBOOK.md） */
  playbookPath?: string;
  /** タスク別Markdownプロンプトの保存場所 */
  prompts?: {
    /** 省略時は bot.memoryDir/prompts */
    directory?: string;
  };
  tools?: {
    /** tool calling 全体の最大ラウンド数 */
    maxRounds?: number;
    misskey?: MisskeyToolsConfig;
    /** 外部MCPサーバー。キーがserver名、値が接続設定。 */
    mcpServers?: Record<string, McpServerConfig>;
  };
  /** モジュール機能をLLM toolとして自然言語実行するオーケストレータ */
  orchestrator?: {
    enabled?: boolean;
    /** hybrid: 既存exact keyword優先 / full: capability化済み旧keywordもLLM経由 */
    mode?: 'hybrid' | 'full';
    maxActionsPerTurn?: number;
  };
  autoNote?: AutoNoteConfig;
  randomTalk?: RandomTalkConfig;
  chat?: AichatChatConfig;
  engagement?: {
    blockedUsers?: string[];
    noResponseBackoffMinutes?: number;
  };
  audit?: {
    enabled?: boolean;
  };
  affinity?: {
    enabled?: boolean;
    ignoreThreshold?: number;
    decayIdleDays?: number;
    decayIntervalDays?: number;
  };
  memory?: {
    enabled?: boolean;
    readEnabled?: boolean;
    writeEnabled?: boolean;
    path?: string;
    maxInjectedUserEntries?: number;
    maxInjectedObservations?: number;
    extractionMinUserTurns?: number;
    extractionTurnInterval?: number;
    observationRetentionDays?: number;
    eventRetentionDays?: number;
    episodeRetentionDays?: number;
  };
  emojis?: {
    cacheTtlHours?: number;
    nsfwCategories?: string[];
  };
  wander?: {
    enabled?: boolean;
    timelines?: ('home' | 'local' | 'hybrid' | 'global')[];
    followingOnly?: boolean;
    activeHours?: {
      start?: number;
      end?: number;
    };
    minGapMinutes?: number;
    minRunsPerHour?: number;
    maxRunsPerHour?: number;
    postCooldownMinutes?: number;
    maxReactionsPerRun?: number;
    replyProbability?: number;
    postProbability?: number;
    replyMaxAgeMinutes?: number;
    reactionMaxAgeMinutes?: number;
    userReplyCooldownMinutes?: number;
    userReactionCooldownMinutes?: number;
    appendHashtag?: boolean;
    /** 独り言で低頻度アンケート（poll）を許可するか（既定: false） */
    allowPoll?: boolean;
    /** 1日あたりのアンケート投稿上限（既定: 1） */
    maxPollsPerDay?: number;
  };
  reactionFollowUp?: {
    enabled?: boolean;
    minAffinity?: number;
    probability?: number;
    delaySeconds?: number;
    userCooldownMinutes?: number;
    noteMaxAgeMinutes?: number;
  };
  /** 会話の連投合流・割り込み・引き際制御（P-01 / P-02 / P-04） */
  conversation?: {
    /** 連投合流の待機窓（ms、0で無効、推奨: 3000） */
    coalesceWindowMs?: number;
    /** 連投合流の最大延長時間（ms、既定: 6000） */
    coalesceMaxWaitMs?: number;
    /** Read-only生成中の連続中断上限回数（既定: 2） */
    maxAbortRetries?: number;
    /** 投稿直前に親ノート削除を確認して無音中断するか（既定: true） */
    verifyParentNoteBeforeReply?: boolean;
    /** 公開スレッドがこのターン数以上に続いたら home へ縮小する（0で無効、既定: 3） */
    autoDowngradeVisibilityAfterTurns?: number;
    /** 引き際・撤回・複数人スレッド配慮ガイドを有効にするか（既定: true） */
    enableHorizonGuidance?: boolean;
  };
  /** 自律行動の安全ガードレール（Kill Switch / Dry-run / ハード予算 / サーキットブレーカー） */
  guardrails?: {
    dryRun?: boolean;
    features?: {
      wanderReply?: boolean;
      wanderPost?: boolean;
      wanderReaction?: boolean;
      wanderPoll?: boolean;
      reactionFollowUp?: boolean;
      coalesceInterrupt?: boolean;
      presenceReaction?: boolean;
      eventFollowUp?: boolean;
    };
    maxAutonomousActionsPerHour?: number;
    maxAutonomousActionsPerDay?: number;
    maxAutonomousPerUserPerDay?: number;
    circuitBreakerTripCount?: number;
    circuitBreakerCooldownMinutes?: number;
  };
  /** 思考中・調査中の微細なリアクション表示（P-03） */
  presenceReaction?: {
    enabled?: boolean;
    delayMs?: number;
    thinkingEmoji?: string;
    searchingEmoji?: string;
  };
  /** 記憶由来の1回限りイベントフォロー（P-07） */
  eventFollowUp?: {
    enabled?: boolean;
    userCooldownHours?: number;
    maxPerDay?: number;
    minAgeHours?: number;
    maxAgeDays?: number;
  };
};

export type ExaConfig = {
  enabled?: boolean;
  apiKey?: string;
  search?: {
    enabled?: boolean;
    maxResults?: number;
  };
  read?: {
    enabled?: boolean;
    maxCharacters?: number;
  };
};

export type KagiConfig = {
  enabled?: boolean;
  apiKey?: string;
  search?: {
    enabled?: boolean;
    maxResults?: number;
    workflow?: 'search' | 'images' | 'videos' | 'news' | 'podcasts';
    lensId?: string;
    region?: string;
    safeSearch?: boolean;
    timeoutSeconds?: number;
    extractCount?: number;
    extractTimeoutSeconds?: number;
    extractMaxCharacters?: number;
  };
  read?: {
    enabled?: boolean;
    maxCharacters?: number;
    maxTotalCharacters?: number;
    timeoutSeconds?: number;
  };
  fastgpt?: {
    enabled?: boolean;
    cache?: boolean;
    maxCharacters?: number;
  };
  summarizer?: {
    enabled?: boolean;
    engine?: 'cecil' | 'agnes' | 'daphne' | 'muriel';
    summaryType?: 'summary' | 'takeaway';
    targetLanguage?: string;
    cache?: boolean;
    maxCharacters?: number;
  };
};

export type SentryConfig = {
  enabled?: boolean;
  dsn?: string;
  environment?: string;
  release?: string;
  tracesSampleRate?: number;
  disabledIntegrations?: string[];
};

export type Config = {
  server: {
    host: string;
    name?: string;
    wsUrl: string;
    apiUrl: string;
  };
  bot: {
    token: string;
    names?: string[];
    master?: string;
    masterUserId?: string;
    memoryDir?: string;
    userAgent?: {
      http?: string;
      websocket?: string;
    };
  };
  features: {
    keyword?: boolean;
    reversi?: boolean;
    noting?: boolean;
    chart?: boolean;
    timeSignal?: boolean;
    serverMonitoring?: boolean;
    checkEmojis?: boolean;
    checkEmojisAtOnce?: boolean;
    maze?: boolean;
    poll?: boolean;
  };
  posting: {
    forceNonPublic?: boolean;
    defaultVisibility?: string;
  };
  follow: {
    allowedHosts?: string[];
    excludeInstances?: string[];
  };
  mecab: {
    path?: string;
    dictionaryPath?: string;
  };
  llm: {
    openai?: OpenaiProviderConfig;
    budget?: LlmBudgetConfig;
  };
  aichat: AichatConfig;
  integrations: {
    exa?: ExaConfig;
    kagi?: KagiConfig;
  };
  earthquakeWarning?: {
    enabled?: boolean;
    minIntensityThreshold?: number;
    minMagnitudeForWeak?: number;
    earthquakeInfoEnabled?: boolean;
    websocketReconnectMaxAttempts?: number;
    websocketReconnectDelay?: number;
    maxReconnectDelay?: number;
    heartbeatTimeoutMs?: number;
    heartbeatIntervalMs?: number;
    p2pWebSocketUrl?: string;
    wolfxWebSocketUrl?: string;
    wolfxTsunamiEnabled?: boolean;
    wolfxTsunamiWebSocketUrl?: string;
    wolfxSpecialEqEnabled?: boolean;
    wolfxSpecialEqWebSocketUrl?: string;
    wolfxSpecialEqSnapshotUrl?: string;
    jmaXmlEnabled?: boolean;
    jmaXmlFeedUrl?: string;
    jmaXmlPollIntervalMs?: number;
    wolfxEarthquakeInfoWebSocketUrl?: string;
    wolfxEarthquakeInfoSnapshotUrl?: string;
  };
  kiatsu?: {
    enabled?: boolean;
    latitude?: number;
    longitude?: number;
    locationName?: string;
    requestTimeoutMs?: number;
    updateIntervalMs?: number;
    /** 3時間気圧変化 ΔP がこの値以下（より深い負値）になったら投稿する */
    alertThresholdHpa?: number;
    /** 投稿解除までの幅。閾値ちかくでの投稿の往復（チャタリング）を防ぐ */
    hysteresisHpa?: number;
    maxPostsPerDay?: number;
    maxErrorRetries?: number;
    errorCooldownMs?: number;
  };
  weather?: {
    place?: string;
    postHour?: number;
  };
  sentry?: SentryConfig;
  updateChecker?: {
    enabled?: boolean;
    repository?: string;
    intervalMinutes?: number;
  };
  info?: {
    eventLoopMonitoringInterval?: number;
    enableGCMonitoring?: boolean;
    precision?: number;
  };
};

/** config.toml の入力。ネストは起動時に検査するため部分的に unknown を許容する。 */
export type RawConfig = {
  server?: Partial<Config['server']>;
  bot?: Partial<Config['bot']>;
  features?: Partial<Config['features']>;
  posting?: Partial<Config['posting']>;
  follow?: Partial<Config['follow']>;
  mecab?: Partial<Config['mecab']>;
  llm?: {
    openai?: OpenaiProviderConfig;
    budget?: LlmBudgetConfig;
  };
  aichat?: AichatConfig;
  integrations?: Partial<Config['integrations']>;
  earthquakeWarning?: Config['earthquakeWarning'];
  kiatsu?: Config['kiatsu'];
  weather?: Partial<NonNullable<Config['weather']>>;
  sentry?: SentryConfig;
  updateChecker?: Partial<NonNullable<Config['updateChecker']>>;
  info?: Partial<NonNullable<Config['info']>>;
  [key: string]: unknown;
};

export class ConfigError extends Error {
  public readonly issues: string[];

  constructor(issues: string[]) {
    super(`Invalid configuration:\n- ${issues.join('\n- ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

type LeafType =
  | 'string'
  | 'boolean'
  | 'number'
  | 'integer'
  | 'stringArray'
  | 'visibility'
  | 'jsonMode'
  | 'timelines'
  | 'mcpServers';

type SchemaNode = {
  [key: string]: LeafType | SchemaNode;
};

/**
 * config の正本。ここにないキーは typo や旧設定の残置として起動時に拒否する。
 * fork 専用 schema なので、バージョン番号や旧形式のエイリアスは持たない。
 */
const CONFIG_SCHEMA: SchemaNode = {
  server: {
    host: 'string',
    name: 'string',
  },
  bot: {
    token: 'string',
    names: 'stringArray',
    master: 'string',
    masterUserId: 'string',
    memoryDir: 'string',
    userAgent: {
      http: 'string',
      websocket: 'string',
    },
  },
  features: {
    keyword: 'boolean',
    reversi: 'boolean',
    noting: 'boolean',
    chart: 'boolean',
    timeSignal: 'boolean',
    serverMonitoring: 'boolean',
    checkEmojis: 'boolean',
    checkEmojisAtOnce: 'boolean',
    maze: 'boolean',
    poll: 'boolean',
  },
  posting: {
    forceNonPublic: 'boolean',
    defaultVisibility: 'visibility',
  },
  follow: {
    allowedHosts: 'stringArray',
    excludeInstances: 'stringArray',
  },
  mecab: {
    path: 'string',
    dictionaryPath: 'string',
  },
  weather: {
    place: 'string',
    postHour: 'integer',
  },
  llm: {
    openai: {
      apiKey: 'string',
      baseUrl: 'string',
      model: 'string',
      temperature: 'number',
      maxTokens: 'integer',
      timeoutMs: 'integer',
      jsonMode: 'jsonMode',
    },
    budget: {
      enabled: 'boolean',
      maxCallsPerDay: 'integer',
      maxConsecutiveErrors: 'integer',
      errorBackoffMinutes: 'number',
    },
  },
  aichat: {
    enabled: 'boolean',
    followingOnly: 'boolean',
    respondToAllMentions: 'boolean',
    allowNonMasterWebTools: 'boolean',
    playbookPath: 'string',
    prompts: {
      directory: 'string',
    },
    tools: {
      maxRounds: 'integer',
      misskey: {
        enabled: 'boolean',
        allowReaction: 'boolean',
      },
      mcpServers: 'mcpServers',
    },
    orchestrator: {
      enabled: 'boolean',
      mode: 'string',
      maxActionsPerTurn: 'integer',
    },
    autoNote: {
      enabled: 'boolean',
      prompt: 'string',
      probability: 'number',
      intervalMinutes: 'number',
      disableNightPosting: 'boolean',
      nightHours: {
        start: 'integer',
        end: 'integer',
      },
    },
    randomTalk: {
      enabled: 'boolean',
    },
    chat: {
      enabled: 'boolean',
      prompt: 'string',
      webSearch: 'boolean',
    },
    engagement: {
      blockedUsers: 'stringArray',
      noResponseBackoffMinutes: 'number',
    },
    audit: {
      enabled: 'boolean',
    },
    affinity: {
      enabled: 'boolean',
      ignoreThreshold: 'number',
      decayIdleDays: 'number',
      decayIntervalDays: 'number',
    },
    memory: {
      enabled: 'boolean',
      readEnabled: 'boolean',
      writeEnabled: 'boolean',
      path: 'string',
      maxInjectedUserEntries: 'integer',
      maxInjectedObservations: 'integer',
      extractionMinUserTurns: 'integer',
      extractionTurnInterval: 'integer',
      observationRetentionDays: 'number',
      eventRetentionDays: 'number',
      episodeRetentionDays: 'number',
    },
    emojis: {
      cacheTtlHours: 'number',
      nsfwCategories: 'stringArray',
    },
    wander: {
      enabled: 'boolean',
      timelines: 'timelines',
      followingOnly: 'boolean',
      activeHours: {
        start: 'integer',
        end: 'integer',
      },
      minGapMinutes: 'number',
      minRunsPerHour: 'integer',
      maxRunsPerHour: 'integer',
      postCooldownMinutes: 'number',
      maxReactionsPerRun: 'integer',
      replyProbability: 'number',
      postProbability: 'number',
      replyMaxAgeMinutes: 'number',
      reactionMaxAgeMinutes: 'number',
      userReplyCooldownMinutes: 'number',
      userReactionCooldownMinutes: 'number',
      appendHashtag: 'boolean',
      allowPoll: 'boolean',
      maxPollsPerDay: 'integer',
    },
    reactionFollowUp: {
      enabled: 'boolean',
      minAffinity: 'number',
      probability: 'number',
      delaySeconds: 'number',
      userCooldownMinutes: 'number',
      noteMaxAgeMinutes: 'number',
    },
    conversation: {
      coalesceWindowMs: 'integer',
      coalesceMaxWaitMs: 'integer',
      maxAbortRetries: 'integer',
      verifyParentNoteBeforeReply: 'boolean',
      autoDowngradeVisibilityAfterTurns: 'integer',
      enableHorizonGuidance: 'boolean',
    },
    guardrails: {
      dryRun: 'boolean',
      features: {
        wanderReply: 'boolean',
        wanderPost: 'boolean',
        wanderReaction: 'boolean',
        wanderPoll: 'boolean',
        reactionFollowUp: 'boolean',
        coalesceInterrupt: 'boolean',
        presenceReaction: 'boolean',
        eventFollowUp: 'boolean',
      },
      maxAutonomousActionsPerHour: 'integer',
      maxAutonomousActionsPerDay: 'integer',
      maxAutonomousPerUserPerDay: 'integer',
      circuitBreakerTripCount: 'integer',
      circuitBreakerCooldownMinutes: 'integer',
    },
    presenceReaction: {
      enabled: 'boolean',
      delayMs: 'integer',
      thinkingEmoji: 'string',
      searchingEmoji: 'string',
    },
    eventFollowUp: {
      enabled: 'boolean',
      userCooldownHours: 'number',
      maxPerDay: 'integer',
      minAgeHours: 'number',
      maxAgeDays: 'number',
    },
  },
  integrations: {
    exa: {
      enabled: 'boolean',
      apiKey: 'string',
      search: {
        enabled: 'boolean',
        maxResults: 'integer',
      },
      read: {
        enabled: 'boolean',
        maxCharacters: 'integer',
      },
    },
    kagi: {
      enabled: 'boolean',
      apiKey: 'string',
      search: {
        enabled: 'boolean',
        maxResults: 'integer',
        workflow: 'string',
        lensId: 'string',
        region: 'string',
        safeSearch: 'boolean',
        timeoutSeconds: 'number',
        extractCount: 'integer',
        extractTimeoutSeconds: 'number',
        extractMaxCharacters: 'integer',
      },
      read: {
        enabled: 'boolean',
        maxCharacters: 'integer',
        maxTotalCharacters: 'integer',
        timeoutSeconds: 'number',
      },
      fastgpt: {
        enabled: 'boolean',
        cache: 'boolean',
        maxCharacters: 'integer',
      },
      summarizer: {
        enabled: 'boolean',
        engine: 'string',
        summaryType: 'string',
        targetLanguage: 'string',
        cache: 'boolean',
        maxCharacters: 'integer',
      },
    },
  },
  earthquakeWarning: {
    enabled: 'boolean',
    minIntensityThreshold: 'number',
    minMagnitudeForWeak: 'number',
    earthquakeInfoEnabled: 'boolean',
    websocketReconnectMaxAttempts: 'integer',
    websocketReconnectDelay: 'number',
    maxReconnectDelay: 'number',
    heartbeatTimeoutMs: 'number',
    heartbeatIntervalMs: 'number',
    p2pWebSocketUrl: 'string',
    wolfxWebSocketUrl: 'string',
    wolfxTsunamiEnabled: 'boolean',
    wolfxTsunamiWebSocketUrl: 'string',
    wolfxSpecialEqEnabled: 'boolean',
    wolfxSpecialEqWebSocketUrl: 'string',
    wolfxSpecialEqSnapshotUrl: 'string',
    jmaXmlEnabled: 'boolean',
    jmaXmlFeedUrl: 'string',
    jmaXmlPollIntervalMs: 'number',
    wolfxEarthquakeInfoWebSocketUrl: 'string',
    wolfxEarthquakeInfoSnapshotUrl: 'string',
  },
  kiatsu: {
    enabled: 'boolean',
    latitude: 'number',
    longitude: 'number',
    locationName: 'string',
    requestTimeoutMs: 'number',
    updateIntervalMs: 'number',
    alertThresholdHpa: 'number',
    hysteresisHpa: 'number',
    maxPostsPerDay: 'integer',
    maxErrorRetries: 'integer',
    errorCooldownMs: 'number',
  },
  sentry: {
    enabled: 'boolean',
    dsn: 'string',
    environment: 'string',
    release: 'string',
    tracesSampleRate: 'number',
    disabledIntegrations: 'stringArray',
  },
  updateChecker: {
    enabled: 'boolean',
    repository: 'string',
    intervalMinutes: 'number',
  },
  info: {
    eventLoopMonitoringInterval: 'number',
    enableGCMonitoring: 'boolean',
    precision: 'integer',
  },
};

function isObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function deepCopy<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => deepCopy(item)) as T;
  }
  if (isObject(value)) {
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value)) {
      out[key] = deepCopy(value[key]);
    }
    return out as T;
  }
  return value;
}

const MCP_SERVER_CONFIG_KEYS = new Set([
  'enabled',
  'command',
  'args',
  'env',
  'cwd',
  'url',
  'transport',
  'headers',
  'timeoutMs',
  'allowTools',
  'denyTools',
  'allowNonMaster',
  'allowInThirdPartyContext',
  'maxCallsPerTurn',
  'maxTools',
]);

function validateStringList(
  value: unknown,
  path: string,
  issues: string[]
): void {
  if (
    !Array.isArray(value) ||
    value.some((entry) => typeof entry !== 'string')
  ) {
    issues.push(`${path} は文字列配列で指定してください`);
  }
}

function validateStringRecord(
  value: unknown,
  path: string,
  issues: string[]
): void {
  if (!isObject(value)) {
    issues.push(`${path} は文字列のテーブルで指定してください`);
    return;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry !== 'string') {
      issues.push(`${path}.${key} は文字列で指定してください`);
    }
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
    .toLowerCase();
  if (normalized === 'localhost' || normalized === '::1') return true;
  const parts = normalized.split('.');
  return (
    parts.length === 4 &&
    parts[0] === '127' &&
    parts.every((part) => {
      if (!/^\d{1,3}$/.test(part)) return false;
      return Number(part) <= 255;
    })
  );
}

function validateMcpServers(
  value: unknown,
  path: string,
  issues: string[]
): void {
  if (!isObject(value)) {
    issues.push(`${path} はテーブル（[${path}]）として指定してください`);
    return;
  }

  for (const [serverName, serverValue] of Object.entries(value)) {
    const serverPath = `${path}.${serverName}`;
    if (serverName.trim() === '') {
      issues.push(`${path} のサーバー名は空にできません`);
    }
    if (!isObject(serverValue)) {
      issues.push(`${serverPath} はテーブルとして指定してください`);
      continue;
    }

    for (const key of Object.keys(serverValue)) {
      if (!MCP_SERVER_CONFIG_KEYS.has(key)) {
        issues.push(`${serverPath}.${key} は不明な設定キーです`);
      }
    }

    for (const key of [
      'enabled',
      'allowNonMaster',
      'allowInThirdPartyContext',
    ]) {
      const entry = serverValue[key];
      if (entry !== undefined && typeof entry !== 'boolean') {
        issues.push(
          `${serverPath}.${key} は true または false で指定してください`
        );
      }
    }
    for (const key of ['command', 'cwd', 'url']) {
      const entry = serverValue[key];
      if (
        entry !== undefined &&
        (typeof entry !== 'string' || entry.trim() === '')
      ) {
        issues.push(`${serverPath}.${key} は空でない文字列で指定してください`);
      }
    }
    if (serverValue.args !== undefined) {
      validateStringList(serverValue.args, `${serverPath}.args`, issues);
    }
    if (serverValue.allowTools !== undefined) {
      validateStringList(
        serverValue.allowTools,
        `${serverPath}.allowTools`,
        issues
      );
    }
    if (serverValue.denyTools !== undefined) {
      validateStringList(
        serverValue.denyTools,
        `${serverPath}.denyTools`,
        issues
      );
    }
    if (serverValue.env !== undefined) {
      validateStringRecord(serverValue.env, `${serverPath}.env`, issues);
    }
    if (serverValue.headers !== undefined) {
      validateStringRecord(
        serverValue.headers,
        `${serverPath}.headers`,
        issues
      );
    }

    const hasCommand =
      typeof serverValue.command === 'string' &&
      serverValue.command.trim() !== '';
    const hasUrl =
      typeof serverValue.url === 'string' && serverValue.url.trim() !== '';
    if (hasCommand === hasUrl) {
      issues.push(
        `${serverPath} には command または url のどちらか一方だけを指定してください`
      );
    }
    if (hasUrl) {
      try {
        const url = new URL(serverValue.url as string);
        if (url.protocol !== 'https:' && url.protocol !== 'http:') {
          issues.push(
            `${serverPath}.url は http:// または https:// で指定してください`
          );
        } else if (
          url.protocol === 'http:' &&
          !isLoopbackHostname(url.hostname)
        ) {
          issues.push(
            `${serverPath}.url の平文 http:// は loopback だけで指定してください`
          );
        }
      } catch {
        issues.push(`${serverPath}.url が URL として不正です`);
      }
    }
    if (
      serverValue.transport !== undefined &&
      serverValue.transport !== 'auto' &&
      serverValue.transport !== 'streamable-http' &&
      serverValue.transport !== 'sse'
    ) {
      issues.push(
        `${serverPath}.transport は auto / streamable-http / sse で指定してください`
      );
    }
    if (serverValue.transport !== undefined && !hasUrl) {
      issues.push(`${serverPath}.transport は url 指定時だけ使えます`);
    }

    validateRange(
      serverValue,
      'timeoutMs',
      serverPath,
      1,
      120_000,
      issues,
      true
    );
    validateRange(
      serverValue,
      'maxCallsPerTurn',
      serverPath,
      1,
      20,
      issues,
      true
    );
    validateRange(serverValue, 'maxTools', serverPath, 1, 200, issues, true);
  }
}

function leafTypeName(type: LeafType): string {
  switch (type) {
    case 'string':
      return '文字列';
    case 'boolean':
      return 'true または false';
    case 'number':
      return '数値';
    case 'integer':
      return '整数';
    case 'stringArray':
      return '文字列配列';
    case 'visibility':
      return 'public / home / followers / specified';
    case 'jsonMode':
      return '"none" または "json_object"';
    case 'timelines':
      return 'home / local / hybrid / global の配列';
    case 'mcpServers':
      return 'MCPサーバー設定のテーブル';
  }
}

function validateLeaf(
  value: unknown,
  type: LeafType,
  path: string,
  issues: string[]
): void {
  if (type === 'mcpServers') {
    validateMcpServers(value, path, issues);
    return;
  }

  const invalid = (() => {
    switch (type) {
      case 'string':
        return typeof value !== 'string';
      case 'boolean':
        return typeof value !== 'boolean';
      case 'number':
        return typeof value !== 'number' || !Number.isFinite(value);
      case 'integer':
        return typeof value !== 'number' || !Number.isInteger(value);
      case 'stringArray':
        return (
          !Array.isArray(value) ||
          value.some(
            (entry) => typeof entry !== 'string' || entry.trim() === ''
          )
        );
      case 'visibility':
        return (
          typeof value !== 'string' ||
          !['public', 'home', 'followers', 'specified'].includes(value)
        );
      case 'jsonMode':
        return value !== 'none' && value !== 'json_object';
      case 'timelines': {
        const allowed = new Set(['home', 'local', 'hybrid', 'global']);
        return (
          !Array.isArray(value) ||
          value.some(
            (entry) => typeof entry !== 'string' || !allowed.has(entry)
          )
        );
      }
    }
  })();

  if (invalid) {
    issues.push(`${path} は${leafTypeName(type)}で指定してください`);
  }
}

function validateSchemaNode(
  value: unknown,
  schema: SchemaNode | LeafType,
  path: string,
  issues: string[]
): void {
  if (typeof schema === 'string') {
    validateLeaf(value, schema, path, issues);
    return;
  }
  if (!isObject(value)) {
    issues.push(`${path} はテーブル（[${path}]）として指定してください`);
    return;
  }

  for (const [key, childValue] of Object.entries(value)) {
    if (childValue === undefined) continue;
    const childSchema = schema[key];
    const childPath = path ? `${path}.${key}` : key;
    if (!Object.prototype.hasOwnProperty.call(schema, key)) {
      issues.push(`${childPath} は不明な設定キーです`);
      continue;
    }
    validateSchemaNode(childValue, childSchema, childPath, issues);
  }
}

function validateRange(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  min: number,
  max: number,
  issues: string[],
  integer = false
): void {
  const value = obj[key];
  if (
    value === undefined ||
    typeof value !== 'number' ||
    !Number.isFinite(value)
  ) {
    return;
  }
  if (value < min || value > max || (integer && !Number.isInteger(value))) {
    issues.push(
      `${path}.${key} は ${min}〜${max} の${integer ? '整数' : '数値'}で指定してください`
    );
  }
}

function validatePositive(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[],
  allowZero = false
): void {
  const value = obj[key];
  if (
    value === undefined ||
    typeof value !== 'number' ||
    !Number.isFinite(value)
  ) {
    return;
  }
  if (allowZero ? value < 0 : value <= 0) {
    issues.push(
      `${path}.${key} は ${allowZero ? '0 以上' : '正の数'}で指定してください`
    );
  }
}

function validateProbability(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[]
): void {
  validateRange(obj, key, path, 0, 1, issues);
}

function validateHour(
  obj: Record<string, unknown>,
  key: string,
  path: string,
  issues: string[]
): void {
  validateRange(obj, key, path, 0, 23, issues, true);
}

function normalizeHost(rawHost: string, issues: string[]): string {
  const host = rawHost.trim().replace(/\/+$/, '');

  if (!/^https?:\/\//i.test(host)) {
    issues.push(
      'server.host は http:// または https:// で始まる必要があります'
    );
    return host;
  }

  try {
    const url = new URL(host);
    if (!url.hostname) {
      issues.push('server.host にホスト名がありません');
    }
    return host;
  } catch {
    issues.push(`server.host が URL として不正です: ${rawHost}`);
    return host;
  }
}

function validateConnectionSections(
  raw: Record<string, unknown>,
  issues: string[]
): void {
  const server = raw.server;
  const bot = raw.bot;
  if (!isObject(server)) {
    issues.push('server はテーブル（[server]）として必須です');
  }
  if (!isObject(bot)) {
    issues.push('bot はテーブル（[bot]）として必須です');
  }

  if (isObject(server)) {
    if (typeof server.host !== 'string' || server.host.trim() === '') {
      issues.push('server.host は必須です');
    } else {
      server.host = normalizeHost(server.host, issues);
    }
  }
  if (isObject(bot)) {
    if (typeof bot.token !== 'string' || bot.token.trim() === '') {
      issues.push('bot.token (アクセストークン) は必須です');
    }
    if (
      bot.masterUserId !== undefined &&
      typeof bot.masterUserId === 'string' &&
      bot.masterUserId.trim() === ''
    ) {
      issues.push('bot.masterUserId は空でない文字列で指定してください');
    }
    if (typeof bot.masterUserId === 'string') {
      bot.masterUserId = bot.masterUserId.trim();
    }
    if (isObject(bot.userAgent)) {
      for (const key of ['http', 'websocket'] as const) {
        const value = bot.userAgent[key];
        if (
          typeof value === 'string' &&
          // oxlint-disable-next-line no-control-regex -- HTTP ヘッダー値で許可される文字以外を検出する
          /[^\x09\x20-\x7e\x80-\xff]/.test(value)
        ) {
          issues.push(
            `bot.userAgent.${key} はHTTPヘッダーで送信可能な文字のみで指定してください`
          );
        }
      }
    }
  }
}

const NODE_TIMER_MAX_MS = 2_147_483_647;
// autoNote のジッターはデフォルト6時間の1/20。設定値に依存せず固定なので、
// 最大ジッターを含めて Node.js のタイマー上限に収まる分数だけを許可する。
const AUTO_NOTE_MAX_JITTER_MS = (6 * 60 * 60 * 1000) / 20;
const MAX_AUTO_NOTE_INTERVAL_MINUTES = Math.floor(
  (NODE_TIMER_MAX_MS - AUTO_NOTE_MAX_JITTER_MS) / (60 * 1000)
);

function validateAichatFeatureSection(
  aichat: Record<string, unknown>,
  issues: string[]
): void {
  if (isObject(aichat.autoNote)) {
    const autoNote = aichat.autoNote;
    validateProbability(autoNote, 'probability', 'aichat.autoNote', issues);
    validatePositive(autoNote, 'intervalMinutes', 'aichat.autoNote', issues);
    validateRange(
      autoNote,
      'intervalMinutes',
      'aichat.autoNote',
      0,
      MAX_AUTO_NOTE_INTERVAL_MINUTES,
      issues
    );
    if (isObject(autoNote.nightHours)) {
      validateHour(
        autoNote.nightHours,
        'start',
        'aichat.autoNote.nightHours',
        issues
      );
      validateHour(
        autoNote.nightHours,
        'end',
        'aichat.autoNote.nightHours',
        issues
      );
    }
  }

  if (
    typeof aichat.playbookPath === 'string' &&
    aichat.playbookPath.includes('\0')
  ) {
    issues.push('aichat.playbookPath が不正です');
  }

  if (isObject(aichat.tools)) {
    validatePositive(aichat.tools, 'maxRounds', 'aichat.tools', issues);
  }

  if (isObject(aichat.orchestrator)) {
    const orchestrator = aichat.orchestrator;
    if (
      orchestrator.mode !== undefined &&
      orchestrator.mode !== 'hybrid' &&
      orchestrator.mode !== 'full'
    ) {
      issues.push(
        'aichat.orchestrator.mode は hybrid または full で指定してください'
      );
    }
    validateRange(
      orchestrator,
      'maxActionsPerTurn',
      'aichat.orchestrator',
      1,
      5,
      issues,
      true
    );
  }

  if (isObject(aichat.engagement)) {
    validatePositive(
      aichat.engagement,
      'noResponseBackoffMinutes',
      'aichat.engagement',
      issues
    );
  }

  if (isObject(aichat.affinity)) {
    validateRange(
      aichat.affinity,
      'ignoreThreshold',
      'aichat.affinity',
      -100,
      0,
      issues
    );
    validatePositive(
      aichat.affinity,
      'decayIdleDays',
      'aichat.affinity',
      issues
    );
    validatePositive(
      aichat.affinity,
      'decayIntervalDays',
      'aichat.affinity',
      issues
    );
  }

  if (isObject(aichat.memory)) {
    const memory = aichat.memory;
    validatePositive(memory, 'maxInjectedUserEntries', 'aichat.memory', issues);
    validatePositive(
      memory,
      'maxInjectedObservations',
      'aichat.memory',
      issues
    );
    validatePositive(memory, 'extractionMinUserTurns', 'aichat.memory', issues);
    validatePositive(memory, 'extractionTurnInterval', 'aichat.memory', issues);
    validatePositive(
      memory,
      'observationRetentionDays',
      'aichat.memory',
      issues
    );
    validatePositive(memory, 'eventRetentionDays', 'aichat.memory', issues);
    validatePositive(memory, 'episodeRetentionDays', 'aichat.memory', issues);
  }

  if (isObject(aichat.emojis)) {
    validatePositive(aichat.emojis, 'cacheTtlHours', 'aichat.emojis', issues);
  }

  if (isObject(aichat.wander)) {
    const wander = aichat.wander;
    if (isObject(wander.activeHours)) {
      validateHour(
        wander.activeHours,
        'start',
        'aichat.wander.activeHours',
        issues
      );
      validateHour(
        wander.activeHours,
        'end',
        'aichat.wander.activeHours',
        issues
      );
    }
    validateProbability(wander, 'replyProbability', 'aichat.wander', issues);
    validateProbability(wander, 'postProbability', 'aichat.wander', issues);
    for (const key of [
      'minGapMinutes',
      'postCooldownMinutes',
      'replyMaxAgeMinutes',
      'reactionMaxAgeMinutes',
      'userReplyCooldownMinutes',
      'userReactionCooldownMinutes',
    ]) {
      validatePositive(wander, key, 'aichat.wander', issues);
    }
    validateRange(
      wander,
      'maxReactionsPerRun',
      'aichat.wander',
      0,
      10,
      issues,
      true
    );
    validateRange(
      wander,
      'minRunsPerHour',
      'aichat.wander',
      0,
      12,
      issues,
      true
    );
    validateRange(
      wander,
      'maxRunsPerHour',
      'aichat.wander',
      0,
      12,
      issues,
      true
    );
    if (
      typeof wander.minRunsPerHour === 'number' &&
      typeof wander.maxRunsPerHour === 'number' &&
      Number.isInteger(wander.minRunsPerHour) &&
      Number.isInteger(wander.maxRunsPerHour) &&
      wander.minRunsPerHour > wander.maxRunsPerHour
    ) {
      issues.push(
        'aichat.wander.minRunsPerHour は maxRunsPerHour 以下で指定してください'
      );
    }
    validateRange(
      wander,
      'maxPollsPerDay',
      'aichat.wander',
      0,
      10,
      issues,
      true
    );
  }

  if (isObject(aichat.reactionFollowUp)) {
    const followUp = aichat.reactionFollowUp;
    validateRange(
      followUp,
      'minAffinity',
      'aichat.reactionFollowUp',
      -100,
      100,
      issues
    );
    validateProbability(
      followUp,
      'probability',
      'aichat.reactionFollowUp',
      issues
    );
    validatePositive(
      followUp,
      'delaySeconds',
      'aichat.reactionFollowUp',
      issues,
      true
    );
    validatePositive(
      followUp,
      'userCooldownMinutes',
      'aichat.reactionFollowUp',
      issues
    );
    validatePositive(
      followUp,
      'noteMaxAgeMinutes',
      'aichat.reactionFollowUp',
      issues
    );
  }

  if (isObject(aichat.conversation)) {
    const conv = aichat.conversation;
    validateRange(
      conv,
      'coalesceWindowMs',
      'aichat.conversation',
      0,
      15000,
      issues,
      true
    );
    validateRange(
      conv,
      'coalesceMaxWaitMs',
      'aichat.conversation',
      0,
      30000,
      issues,
      true
    );
    validateRange(
      conv,
      'maxAbortRetries',
      'aichat.conversation',
      0,
      5,
      issues,
      true
    );
    validateRange(
      conv,
      'autoDowngradeVisibilityAfterTurns',
      'aichat.conversation',
      0,
      20,
      issues,
      true
    );
  }

  if (isObject(aichat.guardrails)) {
    const guard = aichat.guardrails;
    validateRange(
      guard,
      'maxAutonomousActionsPerHour',
      'aichat.guardrails',
      1,
      120,
      issues,
      true
    );
    validateRange(
      guard,
      'maxAutonomousActionsPerDay',
      'aichat.guardrails',
      1,
      500,
      issues,
      true
    );
    validateRange(
      guard,
      'maxAutonomousPerUserPerDay',
      'aichat.guardrails',
      1,
      50,
      issues,
      true
    );
    validateRange(
      guard,
      'circuitBreakerTripCount',
      'aichat.guardrails',
      1,
      50,
      issues,
      true
    );
    validateRange(
      guard,
      'circuitBreakerCooldownMinutes',
      'aichat.guardrails',
      1,
      240,
      issues,
      true
    );
  }

  if (isObject(aichat.presenceReaction)) {
    const presence = aichat.presenceReaction;
    validateRange(
      presence,
      'delayMs',
      'aichat.presenceReaction',
      0,
      30000,
      issues,
      true
    );
  }

  if (isObject(aichat.eventFollowUp)) {
    const eventFollow = aichat.eventFollowUp;
    validatePositive(
      eventFollow,
      'userCooldownHours',
      'aichat.eventFollowUp',
      issues
    );
    validateRange(
      eventFollow,
      'maxPerDay',
      'aichat.eventFollowUp',
      1,
      20,
      issues,
      true
    );
    validatePositive(
      eventFollow,
      'minAgeHours',
      'aichat.eventFollowUp',
      issues
    );
    validatePositive(eventFollow, 'maxAgeDays', 'aichat.eventFollowUp', issues);
  }
}

function validateLlm(raw: Record<string, unknown>, issues: string[]): void {
  if (!isObject(raw.llm)) return;
  if (isObject(raw.llm.budget)) {
    validateRange(
      raw.llm.budget,
      'maxCallsPerDay',
      'llm.budget',
      1,
      100000,
      issues,
      true
    );
    validateRange(
      raw.llm.budget,
      'maxConsecutiveErrors',
      'llm.budget',
      1,
      100,
      issues,
      true
    );
    validatePositive(
      raw.llm.budget,
      'errorBackoffMinutes',
      'llm.budget',
      issues
    );
  }
  if (isObject(raw.llm.openai)) {
    validatePositive(raw.llm.openai, 'maxTokens', 'llm.openai', issues);
    validatePositive(raw.llm.openai, 'timeoutMs', 'llm.openai', issues);
    // baseUrl 等を ${env:...} で指定したのに環境変数が無い場合、
    // 空文字経由で公式OpenAIへフォールバックして会話を送る事故を防ぐ。
    for (const key of ['apiKey', 'baseUrl', 'model'] as const) {
      const value = raw.llm.openai[key];
      if (typeof value !== 'string') continue;
      for (const match of value.matchAll(
        /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g
      )) {
        if ((process.env[match[1]] ?? '') === '') {
          issues.push(
            `llm.openai.${key} が参照する環境変数 ${match[1]} が未設定です`
          );
        }
      }
    }
  }
}

function validateIntegrations(
  raw: Record<string, unknown>,
  issues: string[]
): void {
  if (!isObject(raw.integrations)) return;
  const exa = raw.integrations.exa;
  if (isObject(exa)) {
    if (isObject(exa.search)) {
      validateRange(
        exa.search,
        'maxResults',
        'integrations.exa.search',
        1,
        5,
        issues,
        true
      );
    }
    if (isObject(exa.read)) {
      validateRange(
        exa.read,
        'maxCharacters',
        'integrations.exa.read',
        1,
        5_000_000,
        issues,
        true
      );
    }
  }

  const kagi = raw.integrations.kagi;
  if (isObject(kagi)) {
    if (isObject(kagi.search)) {
      validateRange(
        kagi.search,
        'maxResults',
        'integrations.kagi.search',
        1,
        10,
        issues,
        true
      );
      validateRange(
        kagi.search,
        'timeoutSeconds',
        'integrations.kagi.search',
        0.5,
        4,
        issues
      );
      validateRange(
        kagi.search,
        'extractCount',
        'integrations.kagi.search',
        0,
        10,
        issues,
        true
      );
      validateRange(
        kagi.search,
        'extractTimeoutSeconds',
        'integrations.kagi.search',
        0.5,
        4,
        issues
      );
      validateRange(
        kagi.search,
        'extractMaxCharacters',
        'integrations.kagi.search',
        1,
        100_000,
        issues,
        true
      );
      const workflow = kagi.search.workflow;
      if (
        typeof workflow === 'string' &&
        !['search', 'images', 'videos', 'news', 'podcasts'].includes(workflow)
      ) {
        issues.push(
          'integrations.kagi.search.workflow は search / images / videos / news / podcasts で指定してください'
        );
      }
    }
    if (isObject(kagi.read)) {
      validateRange(
        kagi.read,
        'maxCharacters',
        'integrations.kagi.read',
        1,
        100_000,
        issues,
        true
      );
      validateRange(
        kagi.read,
        'maxTotalCharacters',
        'integrations.kagi.read',
        1,
        100_000,
        issues,
        true
      );
      validateRange(
        kagi.read,
        'timeoutSeconds',
        'integrations.kagi.read',
        0.5,
        10,
        issues
      );
    }
    if (isObject(kagi.fastgpt)) {
      validateRange(
        kagi.fastgpt,
        'maxCharacters',
        'integrations.kagi.fastgpt',
        1,
        100_000,
        issues,
        true
      );
    }
    if (isObject(kagi.summarizer)) {
      validateRange(
        kagi.summarizer,
        'maxCharacters',
        'integrations.kagi.summarizer',
        1,
        100_000,
        issues,
        true
      );
      const engine = kagi.summarizer.engine;
      if (
        typeof engine === 'string' &&
        !['cecil', 'agnes', 'daphne', 'muriel'].includes(engine)
      ) {
        issues.push(
          'integrations.kagi.summarizer.engine は cecil / agnes / daphne / muriel で指定してください'
        );
      }
      const summaryType = kagi.summarizer.summaryType;
      if (
        typeof summaryType === 'string' &&
        !['summary', 'takeaway'].includes(summaryType)
      ) {
        issues.push(
          'integrations.kagi.summarizer.summaryType は summary または takeaway で指定してください'
        );
      }
    }
  }
}

function validateEarthquake(
  raw: Record<string, unknown>,
  issues: string[]
): void {
  if (!isObject(raw.earthquakeWarning)) return;
  validatePositive(
    raw.earthquakeWarning,
    'websocketReconnectDelay',
    'earthquakeWarning',
    issues
  );
  validatePositive(
    raw.earthquakeWarning,
    'maxReconnectDelay',
    'earthquakeWarning',
    issues
  );
  validatePositive(
    raw.earthquakeWarning,
    'heartbeatTimeoutMs',
    'earthquakeWarning',
    issues
  );
  validatePositive(
    raw.earthquakeWarning,
    'heartbeatIntervalMs',
    'earthquakeWarning',
    issues
  );
  validatePositive(
    raw.earthquakeWarning,
    'jmaXmlPollIntervalMs',
    'earthquakeWarning',
    issues
  );
}

function validateKiatsu(raw: Record<string, unknown>, issues: string[]): void {
  if (!isObject(raw.kiatsu)) return;
  const kiatsu = raw.kiatsu;
  const isNumber = (value: unknown): value is number =>
    typeof value === 'number' && Number.isFinite(value);
  const isExplicitlyDisabled = kiatsu.enabled === false;
  const f32 = Math.fround;

  for (const [key, wgsMin, wgsMax, origin, step, count, labelRange] of [
    ['latitude', -90, 90, 22.4, 0.05, 505, '北緯約 22.35〜47.65°'],
    ['longitude', -180, 180, 120, 0.0625, 481, '東経約 119.9375〜150.0625°'],
  ] as const) {
    const value = kiatsu[key];
    if (value === undefined || !isNumber(value)) continue;
    if (value < wgsMin || value > wgsMax) {
      issues.push(
        `kiatsu.${key} は ${wgsMin}〜${wgsMax} の数値で指定してください`
      );
    } else if (!isExplicitlyDisabled) {
      const gridIndex = f32(f32(f32(value) - f32(origin)) / f32(step));
      if (!(gridIndex > -1 && gridIndex < count)) {
        issues.push(
          `kiatsu.${key} は JMA MSM の提供範囲（${labelRange}）で指定してください`
        );
      }
    }
  }

  if ((kiatsu.latitude === undefined) !== (kiatsu.longitude === undefined)) {
    issues.push(
      'kiatsu.latitude と kiatsu.longitude は両方そろえて指定してください'
    );
  }

  if (
    kiatsu.alertThresholdHpa !== undefined &&
    isNumber(kiatsu.alertThresholdHpa)
  ) {
    if (kiatsu.alertThresholdHpa >= 0 || kiatsu.alertThresholdHpa < -10) {
      issues.push(
        'kiatsu.alertThresholdHpa は 0 より小さい負値（-10 以上）で指定してください（例: -2.0）'
      );
    }
  }

  if (kiatsu.hysteresisHpa !== undefined && isNumber(kiatsu.hysteresisHpa)) {
    if (kiatsu.hysteresisHpa < 0 || kiatsu.hysteresisHpa > 5) {
      issues.push('kiatsu.hysteresisHpa は 0〜5 で指定してください');
    }
  }

  const threshold = isNumber(kiatsu.alertThresholdHpa)
    ? kiatsu.alertThresholdHpa
    : -2;
  const hysteresis = isNumber(kiatsu.hysteresisHpa)
    ? kiatsu.hysteresisHpa
    : 0.5;
  if (threshold + hysteresis > 0) {
    issues.push(
      'kiatsu.hysteresisHpa は警報しきい値の絶対値以下にしてください（例: しきい値 -2.0 なら 2.0 以下）'
    );
  }

  const maxTimerMs = 2_147_483_647;
  const minUpdateIntervalMs = isExplicitlyDisabled ? 1 : 60_000;
  for (const [key, minMs] of [
    ['requestTimeoutMs', 1],
    ['updateIntervalMs', minUpdateIntervalMs],
    ['errorCooldownMs', 1],
  ] as const) {
    const value = kiatsu[key];
    if (value === undefined || !isNumber(value)) continue;
    if (value < minMs || value > maxTimerMs) {
      issues.push(
        `kiatsu.${key} は ${minMs}〜${maxTimerMs} の正の数値で指定してください（クォートで囲まない）`
      );
    }
  }

  if (
    kiatsu.maxPostsPerDay !== undefined &&
    isNumber(kiatsu.maxPostsPerDay) &&
    (!Number.isInteger(kiatsu.maxPostsPerDay) || kiatsu.maxPostsPerDay < 1)
  ) {
    issues.push('kiatsu.maxPostsPerDay は 1 以上の整数で指定してください');
  }

  if (
    kiatsu.maxErrorRetries !== undefined &&
    isNumber(kiatsu.maxErrorRetries) &&
    (!Number.isInteger(kiatsu.maxErrorRetries) ||
      kiatsu.maxErrorRetries < 0 ||
      kiatsu.maxErrorRetries > 100)
  ) {
    issues.push('kiatsu.maxErrorRetries は 0〜100 の整数で指定してください');
  }
}

function validateMisc(raw: Record<string, unknown>, issues: string[]): void {
  if (isObject(raw.sentry)) {
    if (
      raw.sentry.enabled === true &&
      (typeof raw.sentry.dsn !== 'string' || raw.sentry.dsn.trim() === '')
    ) {
      issues.push(
        'sentry.enabled = true の場合は sentry.dsn を空白でない文字列で指定してください'
      );
    }
    validateRange(raw.sentry, 'tracesSampleRate', 'sentry', 0, 1, issues);
  }

  if (isObject(raw.weather)) {
    validateHour(raw.weather, 'postHour', 'weather', issues);
  }

  if (isObject(raw.updateChecker)) {
    validatePositive(
      raw.updateChecker,
      'intervalMinutes',
      'updateChecker',
      issues
    );
    if (
      typeof raw.updateChecker.repository === 'string' &&
      !/^[\w.-]+\/[\w.-]+$/.test(raw.updateChecker.repository)
    ) {
      issues.push(
        'updateChecker.repository は owner/repo 形式の文字列で指定してください'
      );
    }
  }

  if (isObject(raw.info)) {
    validatePositive(raw.info, 'eventLoopMonitoringInterval', 'info', issues);
    validateRange(raw.info, 'precision', 'info', 0, 10, issues, true);
  }
}

function deriveWsUrl(host: string): string {
  try {
    const url = new URL(host);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return url.toString().replace(/\/+$/, '');
  } catch {
    return host.replace(/^http/i, 'ws');
  }
}

/**
 * TOML から読んだ fork 専用 config を解決する。I/O も process.exit も行わない。
 * 旧形式との互換や configVersion は持たず、不明なキーは起動時エラーにする。
 */
export function resolveConfig(input: RawConfig): Config {
  const raw = deepCopy(input) as Record<string, unknown>;
  const issues: string[] = [];

  validateSchemaNode(raw, CONFIG_SCHEMA, '', issues);
  validateConnectionSections(raw, issues);
  if (isObject(raw.aichat)) {
    validateAichatFeatureSection(raw.aichat, issues);
  }
  validateLlm(raw, issues);
  validateIntegrations(raw, issues);
  validateEarthquake(raw, issues);
  validateKiatsu(raw, issues);
  validateMisc(raw, issues);

  if (issues.length > 0) {
    throw new ConfigError(issues);
  }

  const serverInput = raw.server as Record<string, unknown>;
  const botInput = raw.bot as Record<string, unknown>;
  const host = serverInput.host as string;
  const token = botInput.token as string;

  const config = {
    server: {
      ...(serverInput as Partial<Config['server']>),
      host,
      wsUrl: deriveWsUrl(host),
      apiUrl: `${host}/api`,
    } as Config['server'],
    bot: {
      ...(botInput as Partial<Config['bot']>),
      token,
    } as Config['bot'],
    features: { ...(raw.features as object | undefined) } as Config['features'],
    posting: { ...(raw.posting as object | undefined) } as Config['posting'],
    follow: { ...(raw.follow as object | undefined) } as Config['follow'],
    mecab: { ...(raw.mecab as object | undefined) } as Config['mecab'],
    llm: { ...(raw.llm as object | undefined) } as Config['llm'],
    aichat: { ...(raw.aichat as object | undefined) } as Config['aichat'],
    integrations: {
      ...(raw.integrations as object | undefined),
    } as Config['integrations'],
    earthquakeWarning: raw.earthquakeWarning as Config['earthquakeWarning'],
    kiatsu: raw.kiatsu as Config['kiatsu'],
    weather: raw.weather as Config['weather'],
    sentry: raw.sentry as Config['sentry'],
    updateChecker: raw.updateChecker as Config['updateChecker'],
    info: raw.info as Config['info'],
  } as Config;
  if (config.llm?.openai != null) {
    for (const key of ['apiKey', 'baseUrl', 'model'] as const) {
      const value = config.llm.openai[key];
      if (typeof value === 'string') {
        config.llm.openai[key] = resolveValueReferences(value, config);
      }
    }
  }
  return config;
}
