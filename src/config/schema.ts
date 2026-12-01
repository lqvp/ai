/**
 * 設定ファイルのスキーマ・既定値・検証。
 * I/O は行わない（純粋な変換のみ）。
 */

export type Config = {
  configVersion?: number;
  host: string;
  serverName?: string;
  i: string;
  aiName?: string[];
  master?: string;
  masterUserId?: string;
  wsUrl: string;
  apiUrl: string;
  userAgent?: {
    http?: string;
    websocket?: string;
  };
  keywordEnabled: boolean;
  reversiEnabled: boolean;
  notingEnabled: boolean;
  chartEnabled: boolean;
  timeSignalEnabled: boolean;
  serverMonitoring: boolean;
  checkEmojisEnabled?: boolean;
  checkEmojisAtOnce?: boolean;
  aiProvider?: {
    provider?: 'gemini' | 'openai';
    openai?: {
      apiKey?: string;
      baseUrl?: string;
      model?: string;
      temperature?: number;
      maxTokens?: number;
      timeoutMs?: number;
      jsonMode?: 'none' | 'json_object';
    };
  };
  gemini?: {
    enabled?: boolean;
    apiKey?: string;
    model?: string;
    thinkingBudget?: number;
    autoNote?: {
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
    randomTalk?: {
      enabled?: boolean;
      probability?: number;
      intervalMinutes?: number;
      followingOnly?: boolean;
      contextRange?: number;
      contextUsageCount?: number;
      enableContext?: boolean;
      /** LLMによるランダムトーク対象ノートの選択（OpenAI互換プロバイダーのみ） */
      llmSelection?: boolean;
    };
    chat?: {
      enabled?: boolean;
      prompt?: string;
      groundingWithGoogleSearch?: boolean;
    };
  };
  aichat?: {
    /** aichat モジュールの明示的な有効化/無効化（省略時はプロバイダー設定に従う） */
    enabled?: boolean;
    /** aichat 起動にフォロー関係（Botが相手をフォロー中）を必須にするか */
    followingOnly?: boolean;
    /** aichat キーワード無しで通常メンションにも応答するか */
    respondToAllMentions?: boolean;
    /** 非マスターユーザーにWeb検索/URL参照ツールを許可するか（デフォルト false） */
    allowNonMasterWebTools?: boolean;
    /** 交流ルール PLAYBOOK.md のパス（省略時は memoryDir/PLAYBOOK.md） */
    playbookPath?: string;
    /** ユーザー単位の応答制御 */
    engagement?: {
      blockedUsers?: string[];
      noResponseBackoffMinutes?: number;
    };
    /** LLM呼び出し全体の日次予算と連続エラー時バックオフ */
    llmBudget?: {
      enabled?: boolean;
      maxCallsPerDay?: number;
      maxConsecutiveErrors?: number;
      errorBackoffMinutes?: number;
    };
    /** Misskey操作ツール（ノート検索・ユーザー検索等は全ユーザー、リアクションはマスター専用） */
    misskeyTools?: {
      enabled?: boolean;
      allowReaction?: boolean;
    };
    /** Step2監査（各メッセージごとの構造化LLM呼び出しでリアクション選定＋好感度メモ更新。無効化でLLMコスト約半減、ただし自動リアクションと好感度メモ更新は停止） */
    step2Audit?: {
      enabled?: boolean;
    };
    /** 好感度・1行メモ管理（aichat-affinity.json） */
    affinity?: {
      enabled?: boolean;
      ignoreThreshold?: number;
      decayIdleDays?: number;
      decayIntervalDays?: number;
    };
    /** インスタンスカスタム絵文字カタログ */
    emojis?: {
      cacheTtlHours?: number;
      nsfwCategories?: string[];
    };
    /** ランダム時刻TL巡回・独り言（mugi-misskey ADR 0002 相当） */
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
    };
    /** リアクション受信時の好感度微増・追いリプ */
    reactionFollowUp?: {
      enabled?: boolean;
      minAffinity?: number;
      probability?: number;
      delaySeconds?: number;
      userCooldownMinutes?: number;
      noteMaxAgeMinutes?: number;
    };
  };
  jina?: {
    enabled?: boolean;
    apiKey?: string;
    search?: {
      enabled?: boolean;
      maxResults?: number;
    };
    read?: {
      enabled?: boolean;
      tokenBudget?: number;
    };
    tool?: {
      maxRounds?: number;
    };
  };
  exa?: {
    enabled?: boolean;
    apiKey?: string;
    search?: {
      enabled?: boolean;
      maxResults?: number;
    };
    tool?: {
      maxRounds?: number;
    };
  };
  mecab?: string;
  mecabDic?: string;
  memoryDir?: string;
  followAllowedHosts?: string[];
  followExcludeInstances?: string[];
  mazeEnable?: boolean;
  pollEnable?: boolean;
  postNotPublic?: boolean;
  defaultVisibility?: string;
  earthquakeWarning?: {
    enabled?: boolean;
    minIntensityThreshold?: number;
    minMagnitudeForWeak?: number;
    /** @deprecated 旧APIのtypoに合わせた設定名。minMagnitudeForWeak を優先する。 */
    minMagunitudeForWeak?: number;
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
  weatherAutoNotePref?: string;
  weatherAutoNoteHour?: number;
  imagen?: {
    enabled?: boolean;
    apiKey?: string;
    model?: string;
  };
  veo?: {
    enabled?: boolean;
    apiKey?: string;
    model?: string;
    pollIntervalMs?: number;
    maxWaitMs?: number;
  };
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

export type RawConfig = Partial<Config> & {
  /** 旧形式（[http] / [websocket] セクション）との互換用 */
  http?: { userAgent?: string };
  websocket?: { userAgent?: string };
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

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function positive(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

/**
 * 正規化で書き換えるセクションのためのディープコピー。
 * TOML 由来の値はプレーンなオブジェクト・配列・プリミティブなので再帰コピーで十分。
 */
function copyForNormalization(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(copyForNormalization);
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (isObject(value)) {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value)) {
      out[key] = copyForNormalization(value[key]);
    }
    return out;
  }
  return value;
}

function normalizeHost(rawHost: string, issues: string[]): string {
  let host = rawHost.trim().replace(/\/+$/, '');

  if (!/^https?:\/\//i.test(host)) {
    issues.push('host は http:// または https:// で始まる必要があります');
    return host;
  }

  try {
    const url = new URL(host);
    if (!url.hostname) {
      issues.push('host にホスト名がありません');
    }
    return host;
  } catch {
    issues.push(`host が URL として不正です: ${rawHost}`);
    return host;
  }
}

function validateAndResolve(input: RawConfig): Config {
  const issues: string[] = [];

  // 正規化結果の書き込み先として入力のコピーを作る（呼び出し元のオブジェクトを壊さない）
  const raw: RawConfig = { ...input };

  if (typeof raw.host !== 'string' || raw.host.trim() === '') {
    issues.push('host は必須です');
  }
  if (typeof raw.i !== 'string' || raw.i.trim() === '') {
    issues.push('i (アクセストークン) は必須です');
  }
  if (raw.masterUserId !== undefined) {
    if (
      typeof raw.masterUserId !== 'string' ||
      raw.masterUserId.trim() === ''
    ) {
      issues.push('masterUserId は空でない文字列で指定してください');
    } else {
      raw.masterUserId = raw.masterUserId.trim();
    }
  }

  const host = normalizeHost(
    typeof raw.host === 'string' ? raw.host : '',
    issues
  );

  // 旧形式の User-Agent 設定を新形式へ移行する
  let userAgent = raw.userAgent;
  if (!isObject(userAgent)) {
    const legacyHttp = raw.http?.userAgent;
    const legacyWs = raw.websocket?.userAgent;
    if (legacyHttp || legacyWs) {
      userAgent = { http: legacyHttp, websocket: legacyWs };
    }
  }

  const gemini = isObject(raw.gemini)
    ? (copyForNormalization(raw.gemini) as Record<string, unknown>)
    : undefined;
  if (gemini) {
    if (gemini.autoNote != null) {
      const autoNote = copyForNormalization(gemini.autoNote) as Record<
        string,
        unknown
      >;
      gemini.autoNote = autoNote;
      if (autoNote.probability !== undefined) {
        const p = Number(autoNote.probability);
        if (!Number.isFinite(p) || p < 0 || p > 1) {
          issues.push('gemini.autoNote.probability は 0〜1 で指定してください');
        }
        autoNote.probability = clamp(Number.isFinite(p) ? p : 0, 0, 1);
      }
      if (autoNote.intervalMinutes !== undefined) {
        autoNote.intervalMinutes = positive(autoNote.intervalMinutes, 1);
      }
      const nightHours = autoNote.nightHours;
      if (isObject(nightHours)) {
        for (const key of ['start', 'end'] as const) {
          const value = nightHours[key];
          if (value !== undefined) {
            const hour = Number(value);
            if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
              issues.push(
                `gemini.autoNote.nightHours.${key} は 0〜23 で指定してください`
              );
            }
          }
        }
      }
    }

    if (gemini.randomTalk != null) {
      const randomTalk = copyForNormalization(gemini.randomTalk) as Record<
        string,
        unknown
      >;
      gemini.randomTalk = randomTalk;
      if (randomTalk.probability !== undefined) {
        const p = Number(randomTalk.probability);
        if (!Number.isFinite(p) || p < 0 || p > 1) {
          issues.push(
            'gemini.randomTalk.probability は 0〜1 で指定してください'
          );
        }
        randomTalk.probability = clamp(Number.isFinite(p) ? p : 0, 0, 1);
      }
      if (randomTalk.intervalMinutes !== undefined) {
        randomTalk.intervalMinutes = positive(randomTalk.intervalMinutes, 1);
      }
    }
  }

  // aiProvider.openai.jsonMode の検証
  if (isObject(raw.aiProvider) && isObject(raw.aiProvider.openai)) {
    const jsonMode = raw.aiProvider.openai.jsonMode;
    if (
      jsonMode !== undefined &&
      jsonMode !== 'none' &&
      jsonMode !== 'json_object'
    ) {
      issues.push(
        'aiProvider.openai.jsonMode は "none" または "json_object" を指定してください'
      );
    }
  }

  // aichat セクションの検証と正規化
  const aichat = isObject(raw.aichat)
    ? (copyForNormalization(raw.aichat) as Record<string, unknown>)
    : undefined;
  if (aichat) {
    if (
      aichat.playbookPath !== undefined &&
      (typeof aichat.playbookPath !== 'string' ||
        aichat.playbookPath.includes('\0'))
    ) {
      issues.push('aichat.playbookPath が不正です');
    }

    if (isObject(aichat.engagement)) {
      const engagement = aichat.engagement;
      if (
        engagement.blockedUsers !== undefined &&
        (!Array.isArray(engagement.blockedUsers) ||
          engagement.blockedUsers.some(
            (entry) => typeof entry !== 'string' || entry.trim() === ''
          ))
      ) {
        issues.push(
          'aichat.engagement.blockedUsers は文字列配列で指定してください'
        );
      }
      if (engagement.noResponseBackoffMinutes !== undefined) {
        const value = Number(engagement.noResponseBackoffMinutes);
        if (!Number.isFinite(value) || value <= 0) {
          issues.push(
            'aichat.engagement.noResponseBackoffMinutes は正の数で指定してください'
          );
        }
      }
    }

    if (isObject(aichat.llmBudget)) {
      const budget = aichat.llmBudget;
      if (budget.maxCallsPerDay !== undefined) {
        const value = Number(budget.maxCallsPerDay);
        if (!Number.isInteger(value) || value < 1 || value > 100000) {
          issues.push(
            'aichat.llmBudget.maxCallsPerDay は 1〜100000 の整数で指定してください'
          );
        }
      }
      if (budget.maxConsecutiveErrors !== undefined) {
        const value = Number(budget.maxConsecutiveErrors);
        if (!Number.isInteger(value) || value < 1 || value > 100) {
          issues.push(
            'aichat.llmBudget.maxConsecutiveErrors は 1〜100 の整数で指定してください'
          );
        }
      }
      if (budget.errorBackoffMinutes !== undefined) {
        const value = Number(budget.errorBackoffMinutes);
        if (!Number.isFinite(value) || value <= 0) {
          issues.push(
            'aichat.llmBudget.errorBackoffMinutes は正の数で指定してください'
          );
        }
      }
    }

    if (isObject(aichat.affinity)) {
      const affinity = aichat.affinity;
      if (affinity.ignoreThreshold !== undefined) {
        const val = Number(affinity.ignoreThreshold);
        if (!Number.isFinite(val) || val < -100 || val > 0) {
          issues.push(
            'aichat.affinity.ignoreThreshold は -100〜0 で指定してください'
          );
        }
        affinity.ignoreThreshold = clamp(
          Number.isFinite(val) ? val : -30,
          -100,
          0
        );
      }
      if (affinity.decayIdleDays !== undefined) {
        affinity.decayIdleDays = positive(affinity.decayIdleDays, 7);
      }
      if (affinity.decayIntervalDays !== undefined) {
        affinity.decayIntervalDays = positive(affinity.decayIntervalDays, 3);
      }
    }

    if (isObject(aichat.emojis)) {
      if (aichat.emojis.cacheTtlHours !== undefined) {
        aichat.emojis.cacheTtlHours = positive(aichat.emojis.cacheTtlHours, 6);
      }
    }

    if (isObject(aichat.wander)) {
      const wander = aichat.wander;
      if (wander.timelines !== undefined) {
        const allowed = new Set(['home', 'local', 'hybrid', 'global']);
        if (
          !Array.isArray(wander.timelines) ||
          wander.timelines.some(
            (tl) => typeof tl !== 'string' || !allowed.has(tl)
          )
        ) {
          issues.push(
            'aichat.wander.timelines は home / local / hybrid / global の配列で指定してください'
          );
        }
      }
      if (isObject(wander.activeHours)) {
        for (const key of ['start', 'end'] as const) {
          const val = wander.activeHours[key];
          if (val !== undefined) {
            const hour = Number(val);
            if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
              issues.push(
                `aichat.wander.activeHours.${key} は 0〜23 で指定してください`
              );
            }
          }
        }
      }
      for (const probKey of ['replyProbability', 'postProbability'] as const) {
        if (wander[probKey] !== undefined) {
          const p = Number(wander[probKey]);
          if (!Number.isFinite(p) || p < 0 || p > 1) {
            issues.push(`aichat.wander.${probKey} は 0〜1 で指定してください`);
          }
          wander[probKey] = clamp(Number.isFinite(p) ? p : 0, 0, 1);
        }
      }
      for (const posKey of [
        'minGapMinutes',
        'postCooldownMinutes',
        'replyMaxAgeMinutes',
        'reactionMaxAgeMinutes',
        'userReplyCooldownMinutes',
        'userReactionCooldownMinutes',
      ] as const) {
        if (wander[posKey] !== undefined) {
          const v = Number(wander[posKey]);
          if (!Number.isFinite(v) || v <= 0) {
            issues.push(`aichat.wander.${posKey} は正の数で指定してください`);
          }
        }
      }
      if (wander.maxReactionsPerRun !== undefined) {
        const v = Number(wander.maxReactionsPerRun);
        if (!Number.isInteger(v) || v < 0 || v > 10) {
          issues.push(
            'aichat.wander.maxReactionsPerRun は 0〜10 の整数で指定してください'
          );
        }
      }
      let minRunsValid = false;
      let maxRunsValid = false;
      for (const key of ['minRunsPerHour', 'maxRunsPerHour'] as const) {
        const rawVal = wander[key];
        if (rawVal !== undefined) {
          const valid =
            typeof rawVal === 'number' &&
            Number.isInteger(rawVal) &&
            rawVal >= 0 &&
            rawVal <= 12;
          if (!valid) {
            issues.push(
              `aichat.wander.${key} は 0〜12 の整数で指定してください`
            );
          } else if (key === 'minRunsPerHour') {
            minRunsValid = true;
          } else {
            maxRunsValid = true;
          }
        }
      }
      if (
        minRunsValid &&
        maxRunsValid &&
        Number(wander.minRunsPerHour) > Number(wander.maxRunsPerHour)
      ) {
        issues.push(
          'aichat.wander.minRunsPerHour は maxRunsPerHour 以下で指定してください'
        );
      }
    }

    if (isObject(aichat.reactionFollowUp)) {
      const followUp = aichat.reactionFollowUp;
      if (followUp.minAffinity !== undefined) {
        const val = Number(followUp.minAffinity);
        if (!Number.isFinite(val) || val < -100 || val > 100) {
          issues.push(
            'aichat.reactionFollowUp.minAffinity は -100〜100 で指定してください'
          );
        }
        followUp.minAffinity = clamp(
          Number.isFinite(val) ? val : 30,
          -100,
          100
        );
      }
      if (followUp.probability !== undefined) {
        const p = Number(followUp.probability);
        if (!Number.isFinite(p) || p < 0 || p > 1) {
          issues.push(
            'aichat.reactionFollowUp.probability は 0〜1 で指定してください'
          );
        }
        followUp.probability = clamp(Number.isFinite(p) ? p : 0.25, 0, 1);
      }
      if (followUp.delaySeconds !== undefined) {
        const d = Number(followUp.delaySeconds);
        if (!Number.isFinite(d) || d < 0) {
          issues.push(
            'aichat.reactionFollowUp.delaySeconds は 0 以上で指定してください'
          );
        }
      }
      for (const posKey of [
        'userCooldownMinutes',
        'noteMaxAgeMinutes',
      ] as const) {
        if (followUp[posKey] !== undefined) {
          const v = Number(followUp[posKey]);
          if (!Number.isFinite(v) || v <= 0) {
            issues.push(
              `aichat.reactionFollowUp.${posKey} は正の数で指定してください`
            );
          }
        }
      }
    }

    raw.aichat = aichat;
  }

  // 正規化で入力を破壊的に書き換えないよう、対象セクションはコピーしてから扱う
  for (const name of ['jina', 'exa'] as const) {
    const section = copyForNormalization(raw[name]);
    if (!isObject(section)) continue;
    const search = section.search;
    if (isObject(search) && search.maxResults !== undefined) {
      const value = Number(search.maxResults);
      if (!Number.isInteger(value) || value < 1 || value > 5) {
        issues.push(`${name}.search.maxResults は 1〜5 で指定してください`);
      }
      search.maxResults = clamp(value, 1, 5);
    }
    const tool = section.tool;
    if (isObject(tool) && tool.maxRounds !== undefined) {
      tool.maxRounds = Math.max(1, Math.floor(Number(tool.maxRounds) || 1));
    }
    raw[name] = section;
  }

  for (const [name, section] of [
    ['earthquakeWarning', raw.earthquakeWarning],
  ] as const) {
    if (!isObject(section)) continue;
    for (const [key, value] of Object.entries(section)) {
      if (value === undefined) continue;
      if (key.endsWith('Ms') || key.endsWith('Delay')) {
        if (!Number.isFinite(Number(value)) || Number(value) <= 0) {
          issues.push(`${name}.${key} は正の数で指定してください`);
        }
      }
    }
  }

  // kiatsu は既定値をモジュール側（src/modules/kiatsu/index.ts）が持つため、
  // ここでは範囲検査だけを行う（値の書き換えはしない）。
  if (raw.kiatsu !== undefined && !isObject(raw.kiatsu)) {
    issues.push('kiatsu はテーブル（[kiatsu]）として指定してください');
  } else if (isObject(raw.kiatsu)) {
    const kiatsu = raw.kiatsu;
    // Node.js のタイマー上限（32-bit 符号付き整数）。これを超えると 1ms に丸められて
    // 高頻度ループになるか、HTTP クライアントのタイムアウトが無効化される。
    const maxTimerMs = 2_147_483_647;
    // TOML で数値は数値型として書かれるため、文字列などは設定ミスとして弾く
    const isNumber = (value: unknown): value is number =>
      typeof value === 'number' && Number.isFinite(value);

    const isExplicitlyDisabled = kiatsu.enabled === false;

    // open-meteo.ts は models=jma_msm（格子中心: 北緯 22.4〜47.6° [0.05°刻み・505点]、
    // 東経 120〜150° [0.0625°刻み・481点]）に固定している。Open-Meteo（Swift Float32 実装）は
    // 格子添字 `(Float32(coord) - Float32(origin)) / Float32(step)` が開区間 `(-1, count)` に
    // 入るときだけ HTTP 200 を返し、等号境界（例: 119.9375° や Float32 丸めで 150.0625° に
    // 落ちる 150.062499°）は HTTP 400 にする。同じ Float32 演算で正確に一致させる。
    // なお enabled = false で明示的に無効化されている場合は WGS84 範囲と型だけを見る。
    const f32 = Math.fround;
    for (const [key, wgsMin, wgsMax, origin, step, count, labelRange] of [
      ['latitude', -90, 90, 22.4, 0.05, 505, '北緯約 22.35〜47.65°'],
      ['longitude', -180, 180, 120, 0.0625, 481, '東経約 119.9375〜150.0625°'],
    ] as const) {
      const value = kiatsu[key];
      if (value === undefined) continue;
      if (!isNumber(value) || value < wgsMin || value > wgsMax) {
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

    // 片側だけの座標指定は拒否する。片方だけだと既定値と組み合わされ、
    // 利用者が意図していない地点の予報を投稿してしまう。
    if ((kiatsu.latitude === undefined) !== (kiatsu.longitude === undefined)) {
      issues.push(
        'kiatsu.latitude と kiatsu.longitude は両方そろえて指定してください'
      );
    }

    if (
      kiatsu.locationName !== undefined &&
      typeof kiatsu.locationName !== 'string'
    ) {
      issues.push('kiatsu.locationName は文字列で指定してください');
    }

    if (kiatsu.alertThresholdHpa !== undefined) {
      const value = kiatsu.alertThresholdHpa;
      // 気圧の低下を負値で表す。0 は「常時警報」になり判定が成立しないため弾く
      // （pressure-trend.ts の evaluateAlert が 0 以上を実行時例外にしている）。
      if (!isNumber(value) || value >= 0 || value < -10) {
        issues.push(
          'kiatsu.alertThresholdHpa は 0 より小さい負値（-10 以上）で指定してください（例: -2.0）'
        );
      }
    }

    if (kiatsu.enabled !== undefined && typeof kiatsu.enabled !== 'boolean') {
      // "false" のような文字列は enabled === false 比較をすり抜けて
      // 有効扱いになるため、型の段階で弾く。
      issues.push('kiatsu.enabled は true または false で指定してください');
    }

    if (kiatsu.hysteresisHpa !== undefined) {
      const value = kiatsu.hysteresisHpa;
      if (!isNumber(value) || value < 0 || value > 5) {
        issues.push('kiatsu.hysteresisHpa は 0〜5 で指定してください');
      }
    }

    // 解除の境界（しきい値 + 幅）が 0 を超えると、気圧が横ばい〜上昇でも
    // 警報が解除されず「下がってきています」と上昇量を投稿しうる。
    // 片方だけ指定された場合も、既定値と組み合わせた実効値で検証する。
    {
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
    }

    // *Ms は正の数値（32-bit タイマー上限以下）として扱う。
    // 稼働時（enabled !== false）の updateIntervalMs は Open-Meteo 無料枠（10,000 calls/日）を
    // 枯渇させないよう最小 60,000ms（1分＝最大 1,440 calls/日）を下限とする。
    // 検証するのは現行スキーマのキーだけ。廃止キー（postIntervalMs など）は
    // 無視するのが約束なので、型や値を理由に起動を止めてはいけない。
    const minUpdateIntervalMs = isExplicitlyDisabled ? 1 : 60_000;
    for (const [key, minMs] of [
      ['requestTimeoutMs', 1],
      ['updateIntervalMs', minUpdateIntervalMs],
      ['errorCooldownMs', 1],
    ] as const) {
      const value = kiatsu[key];
      if (value === undefined) continue;
      if (!isNumber(value) || value < minMs || value > maxTimerMs) {
        issues.push(
          `kiatsu.${key} は ${minMs}〜${maxTimerMs} の正の数値で指定してください（クォートで囲まない）`
        );
      }
    }

    if (kiatsu.maxPostsPerDay !== undefined) {
      const value = kiatsu.maxPostsPerDay;
      if (!isNumber(value) || !Number.isInteger(value) || value < 1) {
        issues.push('kiatsu.maxPostsPerDay は 1 以上の整数で指定してください');
      }
    }

    if (kiatsu.maxErrorRetries !== undefined) {
      const value = kiatsu.maxErrorRetries;
      if (
        !isNumber(value) ||
        !Number.isInteger(value) ||
        value < 0 ||
        value > 100
      ) {
        issues.push(
          'kiatsu.maxErrorRetries は 0〜100 の整数で指定してください'
        );
      }
    }
  }

  if (isObject(raw.updateChecker)) {
    const updateChecker = copyForNormalization(
      raw.updateChecker
    ) as NonNullable<RawConfig['updateChecker']>;
    if (updateChecker.intervalMinutes !== undefined) {
      updateChecker.intervalMinutes = positive(
        updateChecker.intervalMinutes,
        60
      );
    }
    if (
      updateChecker.repository !== undefined &&
      (typeof updateChecker.repository !== 'string' ||
        !/^[\w.-]+\/[\w.-]+$/.test(updateChecker.repository))
    ) {
      issues.push(
        'updateChecker.repository は owner/repo 形式の文字列で指定してください'
      );
    }
    raw.updateChecker = updateChecker;
  }

  if (
    isObject(raw.info) &&
    raw.info.eventLoopMonitoringInterval !== undefined
  ) {
    const info = copyForNormalization(raw.info) as NonNullable<
      RawConfig['info']
    >;
    info.eventLoopMonitoringInterval = positive(
      info.eventLoopMonitoringInterval,
      1000
    );
    raw.info = info;
  }

  if (issues.length > 0) {
    throw new ConfigError(issues);
  }

  let wsUrl = '';
  if (host) {
    try {
      const url = new URL(host);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      wsUrl = url.toString().replace(/\/+$/, '');
    } catch {
      wsUrl = host.replace(/^http/i, 'ws');
    }
  }

  return {
    ...(raw as Config),
    host,
    userAgent: userAgent as Config['userAgent'],
    gemini: gemini as Config['gemini'],
    wsUrl,
    apiUrl: host ? `${host}/api` : '',
  };
}

/**
 * TOML 文字列から設定を解決する。I/O も process.exit も行わない。
 */
export function resolveConfig(raw: RawConfig): Config {
  return validateAndResolve(raw);
}
