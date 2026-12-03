import config from '@/config/index.js';
import {
  FORMAT_DEFAULTS,
  formatDate,
  formatMemoryUsage,
  formatPercent,
  formatPressureSettings,
  formatUptime,
  safeConfigValue,
} from './format.js';
import type { InfoSnapshot } from './types.js';

type Health = {
  icon: string;
  label: string;
  reasons: string[];
};

function onOff(value: boolean): string {
  return value ? '有効' : '無効';
}

function enabledLabel(value: boolean): string {
  return value ? '有効' : '無効';
}

function joinOrNone(names: string[]): string {
  return names.length > 0 ? names.join(', ') : 'なし';
}

function serverLabel(snapshot: InfoSnapshot): string {
  return snapshot.serverName
    ? `${snapshot.serverName} (${snapshot.host})`
    : snapshot.host;
}

function heapRatio(snapshot: InfoSnapshot): number {
  return snapshot.memory.heapUsed / Math.max(1, snapshot.memory.heapTotal);
}

function eventLoopRatio(snapshot: InfoSnapshot): number {
  return snapshot.eventLoopDelayMs / Math.max(1, snapshot.eventLoopIntervalMs);
}

function systemMemoryRatio(snapshot: InfoSnapshot): number {
  return snapshot.systemMemoryUsed / Math.max(1, snapshot.systemMemoryTotal);
}

export function evaluateInfoHealth(snapshot: InfoSnapshot): Health {
  const reasons: string[] = [];
  if (eventLoopRatio(snapshot) >= 0.2) reasons.push('イベントループ遅延大');
  if (heapRatio(snapshot) >= 0.85) reasons.push('heap使用率が高い');
  if (systemMemoryRatio(snapshot) >= 0.9)
    reasons.push('ホストメモリ残量が少ない');
  if (snapshot.modules.failed.length > 0)
    reasons.push('起動失敗モジュールあり');

  if (reasons.length === 0) return { icon: '✅', label: '正常', reasons };
  if (reasons.length === 1) return { icon: '⚠️', label: '注意', reasons };
  return { icon: '🚨', label: '要確認', reasons };
}

function describeWebIntegrations(compact = false): string {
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
      capabilities.length > 0
        ? `Kagi ${capabilities.join(compact ? '+' : '/')}`
        : 'Kagi off'
    );
  } else if (kagi?.enabled === true) {
    parts.push('Kagi key未設定');
  } else {
    parts.push('Kagi off');
  }

  const exa = config.integrations.exa;
  if (exa?.enabled === true && exa.apiKey) {
    const capabilities = [
      exa.search?.enabled !== false ? 'search' : null,
      exa.read?.enabled !== false ? 'read' : null,
    ].filter((value): value is string => value != null);
    parts.push(
      capabilities.length > 0
        ? `Exa ${capabilities.join(compact ? '+' : '/')}`
        : 'Exa off'
    );
  } else if (exa?.enabled === true) {
    parts.push('Exa key未設定');
  } else {
    parts.push('Exa off');
  }

  return parts.join(compact ? ' / ' : ', ');
}

function describeLlmBudget(): string {
  const budget = config.llm.budget;
  if (budget?.enabled === false) return '無効';
  const maxCalls = budget?.maxCallsPerDay ?? 1000;
  const maxErrors = budget?.maxConsecutiveErrors ?? 5;
  const backoffMinutes = budget?.errorBackoffMinutes ?? 10;
  return `${maxCalls}回/日, 連続エラー${maxErrors}回で${backoffMinutes}分停止`;
}

function describeAichatState(): string {
  const openaiConfigured = Boolean(
    config.llm.openai?.apiKey?.trim() || config.llm.openai?.baseUrl?.trim()
  );
  if (config.aichat.enabled === false) return '❌ 無効';
  return openaiConfigured ? '✅ 有効' : '⚠️ provider未設定';
}

function moduleTotals(snapshot: InfoSnapshot): {
  active: number;
  total: number;
} {
  const active = snapshot.modules.active.length;
  return {
    active,
    total:
      active +
      snapshot.modules.disabled.length +
      snapshot.modules.failed.length +
      snapshot.modules.notRun.length,
  };
}

export function renderPublicInfo(snapshot: InfoSnapshot): string {
  return [
    `ℹ️ **${snapshot.botName} info**`,
    '- 状態: ✅ 稼働中',
    `- バージョン: \`${snapshot.version}\``,
    `- 稼働時間: ${formatUptime(snapshot.uptimeSeconds)}`,
    `- サーバー: ${serverLabel(snapshot)}`,
  ].join('\n');
}

export function renderMasterSummary(snapshot: InfoSnapshot): string {
  const precision = config.info?.precision ?? FORMAT_DEFAULTS.precision;
  const health = evaluateInfoHealth(snapshot);
  const totals = moduleTotals(snapshot);
  const maxRounds = Math.max(
    1,
    Math.floor(config.aichat.tools?.maxRounds ?? 6)
  );
  const webPermission = config.aichat.allowNonMasterWebTools
    ? '全員'
    : 'masterのみ';

  const healthSuffix =
    health.reasons.length > 0 ? `（${health.reasons.join(', ')}）` : '';

  return [
    `💾 **${snapshot.botName} ステータス** — ${health.icon} ${health.label}${healthSuffix}`,
    `\`${snapshot.version}\` / 稼働時間 **${formatUptime(
      snapshot.uptimeSeconds
    )}** / Node \`${snapshot.nodeVersion}\``,
    '',
    '🩺 **ヘルス**',
    `- イベントループ: ${snapshot.eventLoopDelayMs.toFixed(
      precision
    )}ms / ${snapshot.eventLoopIntervalMs}ms (${formatPercent(
      eventLoopRatio(snapshot)
    )})`,
    `- メモリ: Heap ${formatMemoryUsage(
      snapshot.memory.heapUsed
    )}/${formatMemoryUsage(snapshot.memory.heapTotal)} (${formatPercent(
      heapRatio(snapshot)
    )}), RSS ${formatMemoryUsage(snapshot.memory.rss)}, ホスト ${formatPercent(
      systemMemoryRatio(snapshot)
    )}`,
    `- DB: ${snapshot.database.collections.toLocaleString()} コレクション / ${snapshot.database.documents.toLocaleString()}件 / ${formatMemoryUsage(
      snapshot.database.size
    )}`,
    `- GC: ${
      snapshot.gc
        ? `${snapshot.gc.totalGCCount.toLocaleString()}回 / ${snapshot.gc.totalGCTime.toFixed(
            precision
          )}ms`
        : '監視無効'
    }`,
    '',
    '⚙️ **動作**',
    `- aichat: ${describeAichatState()} / 最大${maxRounds}ラウンド / Webツール ${webPermission}`,
    `- LLM: ${safeConfigValue(config.llm.openai?.model)} / 予算 ${describeLlmBudget()}`,
    `- Web: ${describeWebIntegrations(true)}`,
    `- 投稿: ${safeConfigValue(
      config.posting.defaultVisibility
    )} / public投稿制限 ${onOff(config.posting.forceNonPublic === true)}`,
    '',
    '📦 **モジュール**',
    `- 有効 ${totals.active}/${totals.total} / 無効 ${joinOrNone(
      snapshot.modules.disabled
    )} / 起動失敗 ${joinOrNone(snapshot.modules.failed)}`,
    '',
    '`info full` で詳細、`info modules` でモジュール一覧',
  ].join('\n');
}

function renderAiSettings(): string[] {
  const maxRounds = Math.max(
    1,
    Math.floor(config.aichat.tools?.maxRounds ?? 6)
  );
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
  const webPermission = config.aichat.allowNonMasterWebTools
    ? '全員'
    : 'masterのみ';

  return [
    '⚙️ **AI / Web**',
    `- aichat: ${describeAichatState()} / 最大${maxRounds}ラウンド / Webツール ${webPermission}`,
    `- LLM: ${safeConfigValue(config.llm.openai?.model)} / 予算 ${describeLlmBudget()}`,
    `- Web検索・抽出: ${describeWebIntegrations()}`,
    `- 自動ノート: ${autoNoteLabel} / wander: ${enabledLabel(
      wanderEnabled
    )} / 反応追跡: ${enabledLabel(reactionFollowUpEnabled)}`,
  ];
}

function renderFeatureSettings(): string[] {
  const features = [
    ['keyword', config.features.keyword],
    ['reversi', config.features.reversi],
    ['noting', config.features.noting],
    ['chart', config.features.chart],
    ['timeSignal', config.features.timeSignal],
    ['serverMonitoring', config.features.serverMonitoring],
    ['checkEmojis', config.features.checkEmojis],
    ['maze', config.features.maze],
    ['poll', config.features.poll],
  ]
    .map(([name, value]) => `${name}${value ? '✅' : '❌'}`)
    .join(' ');

  const lines = [
    '📮 **投稿・機能・監視**',
    `- 投稿: 公開範囲 ${safeConfigValue(
      config.posting.defaultVisibility
    )} / public投稿制限 ${enabledLabel(config.posting.forceNonPublic === true)}`,
    `- 基本機能: ${features}`,
    `- 地震速報: ${enabledLabel(
      config.earthquakeWarning?.enabled === true
    )} / 更新チェック: ${enabledLabel(config.updateChecker?.enabled === true)}`,
  ];

  const weather = [
    config.weather?.place ? `place ${config.weather.place}` : null,
    config.weather?.postHour != null
      ? `postHour ${config.weather.postHour}`
      : null,
  ].filter(Boolean);
  if (weather.length > 0) lines.push(`- 天気: ${weather.join(' / ')}`);

  const pressure = formatPressureSettings();
  if (pressure) lines.push(pressure);
  return lines;
}

function renderHostDetails(snapshot: InfoSnapshot): string[] {
  const lines = [
    '💻 **ホスト**',
    `- OS: ${snapshot.platform} ${snapshot.osRelease} (${snapshot.arch})`,
    snapshot.cpuModel
      ? `- CPU: ${snapshot.cpuModel} (${snapshot.cpuCount}コア)`
      : `- CPU: ${snapshot.cpuCount}コア`,
    `- Load average: ${snapshot.loadAverage
      .map((value) => value.toFixed(2))
      .join(' / ')}`,
    `- メモリ: ${formatMemoryUsage(
      snapshot.systemMemoryUsed
    )} / ${formatMemoryUsage(snapshot.systemMemoryTotal)} (${formatPercent(
      systemMemoryRatio(snapshot)
    )})`,
  ];
  return lines;
}

function renderModuleSummary(snapshot: InfoSnapshot): string[] {
  const totals = moduleTotals(snapshot);
  const lines = [
    '📦 **モジュール**',
    `- 有効: ${totals.active}/${totals.total}`,
    `- 無効: ${joinOrNone(snapshot.modules.disabled)}`,
    `- 起動失敗: ${joinOrNone(snapshot.modules.failed)}`,
  ];
  if (snapshot.modules.notRun.length > 0) {
    lines.push(`- 未初期化: ${joinOrNone(snapshot.modules.notRun)}`);
  }
  return lines;
}

export function renderMasterFull(snapshot: InfoSnapshot): string {
  const precision = config.info?.precision ?? FORMAT_DEFAULTS.precision;
  const health = evaluateInfoHealth(snapshot);

  const lines = [
    `💾 **${snapshot.botName} 診断情報**`,
    `- バージョン: \`${snapshot.version}\` / Node \`${snapshot.nodeVersion}\``,
    `- 稼働時間: ${formatUptime(snapshot.uptimeSeconds)}（起動: ${formatDate(
      snapshot.startedAt
    )}）`,
    `- サーバー: ${serverLabel(snapshot)}`,
    '',
    '🩺 **ヘルス詳細**',
    `- 状態: ${health.icon} ${health.label}${
      health.reasons.length > 0 ? `（${health.reasons.join(', ')}）` : ''
    }`,
    `- イベントループ: ${snapshot.eventLoopDelayMs.toFixed(
      precision
    )}ms / ${snapshot.eventLoopIntervalMs}ms (${formatPercent(
      eventLoopRatio(snapshot)
    )})`,
    `- Heap: ${formatMemoryUsage(snapshot.memory.heapUsed)} / ${formatMemoryUsage(
      snapshot.memory.heapTotal
    )} (${formatPercent(heapRatio(snapshot))})`,
    `- RSS: ${formatMemoryUsage(
      snapshot.memory.rss
    )} / 外部メモリ: ${formatMemoryUsage(snapshot.memory.external)}`,
    `- DB: ${snapshot.database.collections.toLocaleString()} コレクション / ${snapshot.database.documents.toLocaleString()}件 / ${formatMemoryUsage(
      snapshot.database.size
    )}`,
    snapshot.gc
      ? `- GC: ${snapshot.gc.totalGCCount.toLocaleString()}回 / 合計${snapshot.gc.totalGCTime.toFixed(
          precision
        )}ms / 最終 ${snapshot.gc.lastGCType} ${snapshot.gc.lastGCDuration.toFixed(
          precision
        )}ms`
      : '- GC: 監視無効または --expose-gc 未指定',
    '',
    ...renderAiSettings(),
    '',
    ...renderFeatureSettings(),
    '',
    ...renderHostDetails(snapshot),
    '',
    ...renderModuleSummary(snapshot),
    '',
    '`info modules` でモジュール名一覧',
  ];

  return lines.join('\n');
}

export function renderModuleDetails(snapshot: InfoSnapshot): string {
  const lines = [
    `📦 **${snapshot.botName} モジュール**`,
    `- 有効 (${snapshot.modules.active.length}): ${
      snapshot.modules.active.length > 0
        ? snapshot.modules.active.map((name) => `\`${name}\``).join(' ')
        : 'なし'
    }`,
    `- 無効 (${snapshot.modules.disabled.length}): ${joinOrNone(
      snapshot.modules.disabled
    )}`,
    `- 起動失敗 (${snapshot.modules.failed.length}): ${joinOrNone(
      snapshot.modules.failed
    )}`,
    `- 未初期化 (${snapshot.modules.notRun.length}): ${joinOrNone(
      snapshot.modules.notRun
    )}`,
  ];
  return lines.join('\n');
}

export function renderMasterInfo(
  snapshot: InfoSnapshot,
  kind: 'summary' | 'full' | 'modules' = 'summary'
): string {
  if (kind === 'full') return renderMasterFull(snapshot);
  if (kind === 'modules') return renderModuleDetails(snapshot);
  return renderMasterSummary(snapshot);
}

export function renderInfoError(): string {
  return '⚠️ 情報の取得中にエラーが発生しました。';
}
