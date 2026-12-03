import config from '@/config/index.js';

export type InfoCommandKind = 'summary' | 'full' | 'modules';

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

export function formatPercent(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

export function formatBooleanSetting(value: boolean | undefined): string {
  return value ? FORMAT_DEFAULTS.enabled : FORMAT_DEFAULTS.disabled;
}

export function safeConfigValue<T>(
  value: T | null | undefined,
  fallback: string = FORMAT_DEFAULTS.notSet
): string {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string' && value.trim() === '') return fallback;
  return String(value);
}

/**
 * `info` コマンドとサブコマンドを解釈する。
 * URL中の `infoq` や `information` には反応しない。
 */
export function parseInfoCommand(text: string): InfoCommandKind | null {
  const tokens = text.trim().split(/\s+/).filter(Boolean);

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    const lower = token.toLowerCase();
    let suffix: string | null = null;
    if (lower.startsWith('/info')) suffix = token.slice('/info'.length);
    else if (lower.startsWith('info')) suffix = token.slice('info'.length);
    if (suffix == null) continue;

    // `information` / `info.example.com` / `info@example.com` はコマンドではない。
    // 日本語や句読点が直後に続く場合はコマンドとして扱う。
    if (suffix && /[A-Za-z0-9_.@/-]/.test(suffix[0])) continue;

    if (suffix === '') {
      const subcommand = tokens[i + 1]?.toLowerCase();
      if (subcommand === 'full' || subcommand === 'detail') return 'full';
      if (subcommand === 'modules' || subcommand === 'module') return 'modules';
    }
    return 'summary';
  }

  return null;
}

export function isInfoCommandText(text: string): boolean {
  return parseInfoCommand(text) != null;
}

/**
 * 気圧監視の設定値を安全な粒度で整形する。
 * 座標は公開ノートに流出しうるためここでは出さない。
 */
export function formatPressureSettings(): string {
  const kiatsu = config.kiatsu;
  if (!kiatsu) return '';

  const locationName =
    kiatsu.locationName !== undefined
      ? safeConfigValue(kiatsu.locationName)
      : undefined;
  const alertThreshold = kiatsu.alertThresholdHpa
    ? `${kiatsu.alertThresholdHpa} hPa`
    : FORMAT_DEFAULTS.notSet;
  const updateIntervalMinutes = kiatsu.updateIntervalMs
    ? `${Math.round(kiatsu.updateIntervalMs / 60000)}分`
    : FORMAT_DEFAULTS.notSet;

  const lines: string[] = [
    `- 気圧監視: ${formatBooleanSetting(kiatsu.enabled ?? true)}`,
    `- 地点名: ${safeConfigValue(locationName)}`,
    `- 投稿閾値: ${alertThreshold}`,
    `- 更新間隔: ${updateIntervalMinutes}`,
  ];

  return lines.join('\n');
}
