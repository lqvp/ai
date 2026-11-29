import {
  convertIntensityToNumber,
  convertP2PScale,
  getEarthquakeMagnitude,
} from './format.js';
import type {
  P2PQuakeEarthquakeData,
  P2PQuakeTsunamiData,
  WolfxEarthquakeData,
  WolfxEarthquakeListEntry,
  WolfxSpecialEqData,
  WolfxTsunamiData,
} from './types.js';

const REQUIRED_FIELDS = [
  'type',
  'EventID',
  'AnnouncedTime',
  'Hypocenter',
  'Latitude',
  'Longitude',
  'Serial',
  'Depth',
  'MaxIntensity',
] as const;

/**
 * Wolfx の地震データが期待する形かどうかを検証する。
 */
export function validateEarthquakeData(
  data: unknown,
  log: (message: string) => void = () => {}
): data is WolfxEarthquakeData {
  if (!data || typeof data !== 'object') return false;

  for (const field of REQUIRED_FIELDS) {
    if (!(field in data)) {
      log(`地震データに必須フィールド ${field} がありません`);
      return false;
    }
  }

  const record = data as Record<string, unknown>;

  if (
    typeof record.EventID !== 'string' ||
    typeof record.Hypocenter !== 'string' ||
    typeof record.MaxIntensity !== 'string' ||
    typeof record.Serial !== 'number' ||
    !Number.isFinite(record.Serial)
  ) {
    log('地震データの型が正しくありません');
    return false;
  }

  const magnitude = record.Magnitude ?? record.Magunitude;
  if (
    Number.isNaN(Number(record.Latitude)) ||
    Number.isNaN(Number(record.Longitude)) ||
    typeof magnitude !== 'number' ||
    !Number.isFinite(magnitude) ||
    Number.isNaN(Number(record.Depth))
  ) {
    log('地震データの数値フィールドが無効です');
    return false;
  }

  return true;
}

export function validateTsunamiData(
  data: unknown
): data is P2PQuakeTsunamiData {
  if (!data || typeof data !== 'object') return false;

  const tsunamiData = data as Partial<P2PQuakeTsunamiData>;

  if (typeof tsunamiData.id !== 'string') return false;
  if (tsunamiData.code !== 552) return false;
  if (typeof tsunamiData.time !== 'string') return false;
  if (typeof tsunamiData.cancelled !== 'boolean') return false;
  if (!tsunamiData.issue || typeof tsunamiData.issue !== 'object') return false;
  if (
    typeof tsunamiData.issue.time !== 'string' ||
    typeof tsunamiData.issue.type !== 'string'
  ) {
    return false;
  }
  if (tsunamiData.areas !== undefined && !Array.isArray(tsunamiData.areas)) {
    return false;
  }

  return true;
}

export function validateP2PQuakeEarthquakeData(
  data: unknown
): data is P2PQuakeEarthquakeData {
  if (!data || typeof data !== 'object') return false;
  const quake = data as Partial<P2PQuakeEarthquakeData>;

  if (typeof quake.id !== 'string' || quake.code !== 551) return false;
  if (!quake.issue || typeof quake.issue !== 'object') return false;
  if (
    typeof quake.issue.time !== 'string' ||
    typeof quake.issue.type !== 'string'
  ) {
    return false;
  }
  if (!quake.earthquake || typeof quake.earthquake !== 'object') return false;
  if (
    typeof quake.earthquake.time !== 'string' ||
    typeof quake.earthquake.maxScale !== 'number' ||
    !quake.earthquake.hypocenter ||
    typeof quake.earthquake.hypocenter !== 'object'
  ) {
    return false;
  }

  const hypocenter = quake.earthquake.hypocenter;
  if (
    typeof hypocenter.name !== 'string' ||
    typeof hypocenter.depth !== 'number' ||
    typeof hypocenter.latitude !== 'number' ||
    typeof hypocenter.longitude !== 'number' ||
    typeof hypocenter.magnitude !== 'number'
  ) {
    return false;
  }

  return quake.points === undefined || Array.isArray(quake.points);
}

export function shouldReportP2PQuakeEarthquake(
  data: P2PQuakeEarthquakeData,
  threshold: ReportThreshold
): boolean {
  const intensityValue = convertIntensityToNumber(
    convertP2PScale(data.earthquake.maxScale)
  );
  if (intensityValue < threshold.minIntensity) return false;

  const magnitude = data.earthquake.hypocenter.magnitude;
  if (
    intensityValue < 4 &&
    Number.isFinite(magnitude) &&
    magnitude < threshold.minMagnitudeForWeak
  ) {
    return false;
  }

  return true;
}

/** Wolfx/P2P間の重複判定に使う、発生分+震源地の粗いキー。 */
export function earthquakeMinuteLocationKey(
  time: string,
  location: string
): string {
  const minute = time.replace(/\D/g, '').slice(0, 12);
  return `${minute}|${location}`;
}

export function validateWolfxSpecialEqData(
  data: unknown
): data is WolfxSpecialEqData {
  return Boolean(
    data &&
    typeof data === 'object' &&
    (!('reports' in data) ||
      Array.isArray((data as WolfxSpecialEqData).reports))
  );
}

export function wolfxSpecialEqReportSignature(
  report: NonNullable<WolfxSpecialEqData['reports']>[number],
  appendix?: string
): string {
  return JSON.stringify([report, appendix]);
}

export function validateWolfxTsunamiData(
  data: unknown
): data is WolfxTsunamiData {
  if (!data || typeof data !== 'object') return false;
  const tsunami = data as Partial<WolfxTsunamiData>;

  if (typeof tsunami.status !== 'string') return false;
  if (tsunami.trusted !== undefined && typeof tsunami.trusted !== 'boolean') {
    return false;
  }
  if (
    tsunami.validUntil !== undefined &&
    tsunami.validUntil !== null &&
    typeof tsunami.validUntil !== 'string'
  ) {
    return false;
  }
  if (tsunami.areas !== undefined && !Array.isArray(tsunami.areas)) {
    return false;
  }
  if (
    tsunami.observations !== undefined &&
    !Array.isArray(tsunami.observations)
  ) {
    return false;
  }

  return true;
}

/** Wolfx津波スナップショットが現在有効な公式状態として信頼できるか。 */
export function isTrustedWolfxTsunami(
  data: WolfxTsunamiData,
  now = Date.now()
): boolean {
  if (!data.trusted || !data.validUntil) return false;
  const validUntil = Date.parse(data.validUntil);
  return Number.isFinite(validUntil) && validUntil > now;
}

export function isReportableWolfxTsunami(data: WolfxTsunamiData): boolean {
  return ['active', 'forecast_only', 'cleared'].includes(data.status);
}

/** md5/validUntil更新ではなく、公式内容の変化だけを表す署名。 */
export function wolfxTsunamiSignature(data: WolfxTsunamiData): string {
  const report = data.report ? { ...data.report } : data.report;
  if (report) delete report.validUntil;

  return JSON.stringify([
    data.status,
    report,
    data.areas ?? [],
    data.observations ?? [],
    data.comments ?? {},
    data.text ?? '',
  ]);
}

export function wolfxTsunamiEventKey(data: WolfxTsunamiData): string {
  return data.report?.eventIds?.[0] || data.report?.id || 'unknown';
}

export function validateEarthquakeListEntry(
  data: unknown
): data is WolfxEarthquakeListEntry {
  if (!data || typeof data !== 'object') return false;
  const entry = data as Partial<WolfxEarthquakeListEntry>;

  return (
    typeof entry.Title === 'string' &&
    entry.Title.length > 0 &&
    typeof entry.EventID === 'string' &&
    entry.EventID.length > 0 &&
    typeof entry.time === 'string' &&
    typeof entry.time_full === 'string' &&
    typeof entry.location === 'string' &&
    typeof entry.magnitude === 'string' &&
    typeof entry.shindo === 'string' &&
    typeof entry.depth === 'string' &&
    typeof entry.latitude === 'string' &&
    typeof entry.longitude === 'string' &&
    typeof entry.info === 'string'
  );
}

/** jma_eqlist の No1〜No50 から有効な地震情報だけを順序付きで取り出す。 */
export function extractEarthquakeListEntries(
  data: unknown
): WolfxEarthquakeListEntry[] {
  if (!data || typeof data !== 'object') return [];
  const record = data as Record<string, unknown>;

  return Object.keys(record)
    .filter((key) => /^No\d+$/.test(key))
    .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
    .map((key) => record[key])
    .filter(validateEarthquakeListEntry);
}

export function earthquakeInfoSignature(
  entry: WolfxEarthquakeListEntry
): string {
  return JSON.stringify([
    entry.Title,
    entry.time_full,
    entry.location,
    entry.magnitude,
    entry.shindo,
    entry.depth,
    entry.latitude,
    entry.longitude,
    entry.info,
  ]);
}

export type ReportThreshold = {
  /** これ未満の震度は報告しない */
  minIntensity: number;
  /** 震度4未満の場合に要求するマグニチュード */
  minMagnitudeForWeak: number;
};

/**
 * 設定された閾値を満たす地震かどうか。
 */
export function shouldReportEarthquake(
  data: WolfxEarthquakeData,
  threshold: ReportThreshold
): boolean {
  const intensityValue = convertIntensityToNumber(data.MaxIntensity);

  if (intensityValue < threshold.minIntensity) {
    return false;
  }

  if (
    intensityValue < 4 &&
    getEarthquakeMagnitude(data) < threshold.minMagnitudeForWeak
  ) {
    return false;
  }

  return true;
}

/** 確定済みの地震情報を単独ノートとして報告するかどうか。 */
export function shouldReportEarthquakeInfo(
  entry: WolfxEarthquakeListEntry,
  threshold: ReportThreshold
): boolean {
  const intensityValue = convertIntensityToNumber(entry.shindo);
  if (intensityValue < threshold.minIntensity) return false;

  const magnitude = Number.parseFloat(entry.magnitude);
  if (
    intensityValue < 4 &&
    Number.isFinite(magnitude) &&
    magnitude < threshold.minMagnitudeForWeak
  ) {
    return false;
  }

  return true;
}
