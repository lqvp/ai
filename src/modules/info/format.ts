import config from '@/config/index.js';

export type InfoDatabaseStats = {
  collections: number;
  documents: number;
  size: number;
};

export type InfoGcStats = {
  totalGCCount: number;
  totalGCTime: number;
  lastGCType: string;
  lastGCDuration: number;
};

export type InfoModuleStates = {
  active: string[];
  disabled: string[];
  failed: string[];
  notRun: string[];
};

export type InfoSnapshot = {
  botName: string;
  version: string;
  host: string;
  serverName?: string;
  startedAt: Date;
  uptimeSeconds: number;
  nodeVersion: string;
  platform: string;
  arch: string;
  osRelease: string;
  cpuModel?: string;
  cpuCount: number;
  loadAverage: [number, number, number];
  systemMemoryUsed: number;
  systemMemoryTotal: number;
  eventLoopDelayMs: number;
  eventLoopIntervalMs: number;
  memory: {
    rss: number;
    heapUsed: number;
    heapTotal: number;
    external: number;
  };
  database: InfoDatabaseStats;
  gc?: InfoGcStats;
  modules: InfoModuleStates;
};

export const FORMAT_DEFAULTS = {
  notSet: '未設定',
  enabled: '✅',
  disabled: '❌',
  precision: 2,
} as const;

export function formatMemoryUsage(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(
    sizes.length - 1,
    Math.floor(Math.log(bytes) / Math.log(k))
  );
  const precision = config.info?.precision ?? FORMAT_DEFAULTS.precision;
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(precision))} ${
    sizes[i]
  }`;
}

export function formatUptime(uptime: number): string {
  const days = Math.floor(uptime / 86400);
  const hours = Math.floor((uptime % 86400) / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const seconds = Math.floor(uptime % 60);

  return [
    days > 0 ? `${days}日` : '',
    hours > 0 ? `${hours}時間` : '',
    minutes > 0 ? `${minutes}分` : '',
    days === 0 && hours === 0 && minutes === 0 ? `${seconds}秒` : '',
  ]
    .filter(Boolean)
    .join('');
}

export function formatDate(date: Date | null | undefined): string {
  if (!date) return '不明';
  return new Intl.DateTimeFormat('ja-JP', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

function safeConfigValue<T>(
  value: T | null | undefined,
  fallback: string = FORMAT_DEFAULTS.notSet
): string {
  if (value === null || value === undefined || value === '') return fallback;
  return String(value);
}

export function formatBooleanSetting(value: boolean | undefined): string {
  return value ? FORMAT_DEFAULTS.enabled : FORMAT_DEFAULTS.disabled;
}

export function isInfoCommandText(text: string): boolean {
  return /(?:^|\s)\/?info(?:\s|$)/i.test(text);
}

function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatLoadAverage(loadAverage: [number, number, number]): string {
  return loadAverage.map((value) => value.toFixed(2)).join(' / ');
}

function formatStateNames(names: string[]): string {
  return names.length > 0 ? names.join(', ') : 'なし';
}

function onOff(value: boolean): string {
  return value ? '有効' : '無効';
}

function describeWebIntegrations(): string {
  const parts: string[] = [];

  const kagi = config.integrations.kagi;
  if (kagi?.enabled === true && kagi.apiKey) {
    const capabilities = [
      kagi.search?.enabled !== false ? 'search' : null,
      kagi.read?.enabled !== false ? 'read' : null,
      kagi.fastgpt?.enabled === true ? 'fastgpt' : null,
      kagi.summarizer?.enabled === true ? 'summarizer' : null,
    ].filter((value): value is string => value != null);
    parts.push(
      capabilities.length > 0 ? `Kagi(${capabilities.join('/')})` : 'Kagi(off)'
    );
  } else if (kagi?.enabled === true) {
    parts.push('Kagi(key未設定)');
  } else {
    parts.push('Kagi(off)');
  }

  const exa = config.integrations.exa;
  if (exa?.enabled === true && exa.apiKey) {
    const capabilities = [
      exa.search?.enabled !== false ? 'search' : null,
      exa.read?.enabled !== false ? 'read' : null,
    ].filter((value): value is string => value != null);
    parts.push(
      capabilities.length > 0 ? `Exa(${capabilities.join('/')})` : 'Exa(off)'
    );
  } else if (exa?.enabled === true) {
    parts.push('Exa(key未設定)');
  } else {
    parts.push('Exa(off)');
  }

  return parts.join(', ');
}

function describeLlmBudget(): string {
  const budget = config.llm.budget;
  if (budget?.enabled === false) return '無効';
  const maxCalls = budget?.maxCallsPerDay ?? 1000;
  const maxErrors = budget?.maxConsecutiveErrors ?? 5;
  const backoffMinutes = budget?.errorBackoffMinutes ?? 10;
  return `${maxCalls}回/日, 連続エラー${maxErrors}回で${backoffMinutes}分停止`;
}

export function formatOperationalSettings(): string {
  const openaiConfigured = Boolean(
    config.llm.openai?.apiKey?.trim() || config.llm.openai?.baseUrl?.trim()
  );
  const aichatState =
    config.aichat.enabled === false
      ? '❌ 無効'
      : openaiConfigured
        ? '✅ 有効'
        : '⚠️ provider未設定';
  const maxRounds = Math.max(
    1,
    Math.floor(config.aichat.tools?.maxRounds ?? 6)
  );
  const webPermission = config.aichat.allowNonMasterWebTools
    ? '全員'
    : 'masterのみ';
  const wanderEnabled =
    config.aichat.wander?.enabled ?? Boolean(config.aichat.randomTalk?.enabled);
  const autoNoteEnabled = config.aichat.autoNote?.enabled === true;
  const autoNoteLabel = autoNoteEnabled
    ? wanderEnabled
      ? '有効(wanderにより抑制)'
      : '有効'
    : '無効';
  const reactionFollowUpEnabled =
    config.aichat.reactionFollowUp?.enabled !== false;

  const lines = [
    '⚙️ **動作設定**',
    `- aichat: ${aichatState} / maxRounds: ${maxRounds} / Webツール: ${webPermission}`,
    `- LLM: ${safeConfigValue(config.llm.openai?.model)} / budget: ${describeLlmBudget()}`,
    `- Web検索・抽出: ${describeWebIntegrations()}`,
    `- 自動ノート: ${autoNoteLabel} / wander: ${onOff(
      wanderEnabled
    )} / 反応追跡: ${onOff(reactionFollowUpEnabled)}`,
    `- 投稿公開範囲: ${safeConfigValue(config.posting.defaultVisibility)} / public投稿制限: ${onOff(
      config.posting.forceNonPublic === true
    )}`,
    `- 地震速報: ${onOff(config.earthquakeWarning?.enabled === true)} / 気圧監視: ${onOff(
      config.kiatsu?.enabled !== false
    )} / 更新チェック: ${onOff(config.updateChecker?.enabled === true)}`,
  ];

  return lines.join('\n');
}

export function formatPressureSettings(): string {
  if (!config.kiatsu) return '';

  const updateIntervalMinutes = config.kiatsu.updateIntervalMs
    ? config.kiatsu.updateIntervalMs >= 60_000
      ? `${Math.floor(config.kiatsu.updateIntervalMs / 60000)}分`
      : `${Math.max(1, Math.round(config.kiatsu.updateIntervalMs / 1000))}秒`
    : FORMAT_DEFAULTS.notSet;

  const alertThreshold =
    config.kiatsu.alertThresholdHpa !== undefined
      ? `${config.kiatsu.alertThresholdHpa} hPa`
      : FORMAT_DEFAULTS.notSet;

  const locationName =
    typeof config.kiatsu.locationName === 'string'
      ? config.kiatsu.locationName.trim() || undefined
      : undefined;

  const lines: string[] = [
    '**気圧監視:**',
    `- 気圧監視: ${formatBooleanSetting(config.kiatsu.enabled ?? true)}`,
    // 座標は出さない。公開ノートへの返信に設定値が載ると、監視地点が
    // 第三者に特定されてしまう（locationName は利用者が自分で決めた表示名）。
    `- 地点名: ${safeConfigValue(locationName)}`,
    `- 投稿閾値 (3時間気圧変化): ${alertThreshold}`,
    `- 更新間隔: ${updateIntervalMinutes}`,
  ];

  return lines.join('\n') + '\n';
}

function healthStatus(snapshot: InfoSnapshot): {
  icon: string;
  label: string;
  reasons: string[];
} {
  const reasons: string[] = [];
  const heapRatio =
    snapshot.memory.heapUsed / Math.max(1, snapshot.memory.heapTotal);
  const eventLoopRatio =
    snapshot.eventLoopDelayMs / Math.max(1, snapshot.eventLoopIntervalMs);
  const systemMemoryRatio =
    snapshot.systemMemoryUsed / Math.max(1, snapshot.systemMemoryTotal);

  if (eventLoopRatio >= 0.2) reasons.push('イベントループ遅延大');
  if (heapRatio >= 0.85) reasons.push('heap使用率が高い');
  if (systemMemoryRatio >= 0.9) reasons.push('ホストメモリ残量が少ない');
  if (snapshot.modules.failed.length > 0)
    reasons.push('起動失敗モジュールあり');

  if (reasons.length === 0) return { icon: '✅', label: '正常', reasons };
  if (reasons.length === 1) return { icon: '⚠️', label: '注意', reasons };
  return { icon: '🚨', label: '要確認', reasons };
}

export function formatPublicInfo(snapshot: InfoSnapshot): string {
  const serverLabel = snapshot.serverName
    ? `${snapshot.serverName} (${snapshot.host})`
    : snapshot.host;

  return [
    `ℹ️ **${snapshot.botName} info**`,
    `- バージョン: ${snapshot.version}`,
    `- 稼働時間: ${formatUptime(snapshot.uptimeSeconds)}`,
    `- 接続先: ${serverLabel}`,
    '- 状態: 稼働中',
    '',
    '詳細な診断情報はマスターユーザーのみ表示されます。',
  ].join('\n');
}

export function formatMasterInfo(snapshot: InfoSnapshot): string {
  const precision = config.info?.precision ?? FORMAT_DEFAULTS.precision;
  const heapRatio =
    snapshot.memory.heapUsed / Math.max(1, snapshot.memory.heapTotal);
  const eventLoopRatio =
    snapshot.eventLoopDelayMs / Math.max(1, snapshot.eventLoopIntervalMs);
  const systemMemoryRatio =
    snapshot.systemMemoryUsed / Math.max(1, snapshot.systemMemoryTotal);
  const health = healthStatus(snapshot);
  const totalModules =
    snapshot.modules.active.length +
    snapshot.modules.disabled.length +
    snapshot.modules.failed.length +
    snapshot.modules.notRun.length;

  const lines = [
    `💾 **${snapshot.botName} システム情報**`,
    `- バージョン: ${snapshot.version}`,
    `- 稼働時間: ${formatUptime(snapshot.uptimeSeconds)}（起動: ${formatDate(
      snapshot.startedAt
    )}）`,
    `- 接続先: ${snapshot.host}${snapshot.serverName ? ` (${snapshot.serverName})` : ''}`,
    `- Runtime: Node.js ${snapshot.nodeVersion} / ${snapshot.platform} ${snapshot.arch}`,
    '',
    '🩺 **ヘルス**',
    `- 状態: ${health.icon} ${health.label}${
      health.reasons.length > 0 ? `（${health.reasons.join(', ')}）` : ''
    }`,
    `- イベントループ遅延: ${snapshot.eventLoopDelayMs.toFixed(
      precision
    )}ms / ${snapshot.eventLoopIntervalMs}ms（${formatPercent(eventLoopRatio)}）`,
    `- Heap: ${formatMemoryUsage(snapshot.memory.heapUsed)} / ${formatMemoryUsage(
      snapshot.memory.heapTotal
    )}（${formatPercent(heapRatio)}）`,
    `- RSS: ${formatMemoryUsage(snapshot.memory.rss)} / external: ${formatMemoryUsage(
      snapshot.memory.external
    )}`,
  ];

  if (snapshot.gc) {
    lines.push(
      `- GC: ${snapshot.gc.totalGCCount.toLocaleString()}回 / 合計${snapshot.gc.totalGCTime.toFixed(
        precision
      )}ms / 最終 ${snapshot.gc.lastGCType} ${snapshot.gc.lastGCDuration.toFixed(
        precision
      )}ms`
    );
  } else {
    lines.push('- GC: 監視無効または --expose-gc 未指定');
  }

  lines.push(
    `- DB: ${snapshot.database.collections.toLocaleString()} collections / ${snapshot.database.documents.toLocaleString()} documents / ${formatMemoryUsage(
      snapshot.database.size
    )}`,
    '',
    formatOperationalSettings(),
    '',
    '📦 **モジュール**',
    `- 有効: ${snapshot.modules.active.length}/${totalModules}`,
    `- 無効: ${formatStateNames(snapshot.modules.disabled)}`,
    `- 起動失敗: ${formatStateNames(snapshot.modules.failed)}`
  );

  if (snapshot.modules.notRun.length > 0) {
    lines.push(`- 未初期化: ${formatStateNames(snapshot.modules.notRun)}`);
  }

  lines.push(
    `- 一覧: ${snapshot.modules.active.map((name) => `\`${name}\``).join(' ')}`,
    '',
    '💻 **ホスト**',
    `- OS: ${snapshot.platform} ${snapshot.osRelease} (${snapshot.arch})`
  );

  if (snapshot.cpuModel) {
    lines.push(`- CPU: ${snapshot.cpuModel} (${snapshot.cpuCount}コア)`);
  } else {
    lines.push(`- CPU: ${snapshot.cpuCount}コア`);
  }

  lines.push(
    `- Load average: ${formatLoadAverage(snapshot.loadAverage)}`,
    `- メモリ: ${formatMemoryUsage(snapshot.systemMemoryUsed)} / ${formatMemoryUsage(
      snapshot.systemMemoryTotal
    )}（${formatPercent(systemMemoryRatio)}）`,
    '',
    '💡 この診断情報はマスターユーザーのみに表示されています'
  );

  return lines.join('\n');
}
