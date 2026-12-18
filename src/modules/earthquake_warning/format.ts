/**
 * earthquake_warning の整形処理。
 * 純粋関数のみで構成し、ユニットテストできるようにしている。
 */

import type {
  P2PQuakeEarthquakeData,
  P2PQuakeTsunamiData,
  TsunamiArea,
  WolfxEarthquakeData,
  WolfxEarthquakeListEntry,
  WolfxSpecialEqReport,
  WolfxTsunamiArea,
  WolfxTsunamiData,
  WolfxTsunamiWave,
} from './types.js';

export const JMA_SOURCE_FOOTER =
  '出典：気象庁防災情報XML（加工して表示 / 非公式Bot）';
export const WOLFX_SOURCE_FOOTER =
  '出典：気象庁（Wolfx API経由・加工して表示 / 非公式Bot）';
export const P2P_SOURCE_FOOTER =
  '出典：気象庁（P2P地震情報経由・加工して表示 / 非公式Bot）';

export const EXCERPT_NOTE =
  '（一部抜粋。全対象地域・全文は気象庁の公式情報を確認してください）';

export function appendSourceFooter(message: string, footer: string): string {
  return `${message.trimEnd()}\n\n${footer}`;
}

function highestTsunamiGrade(areas: TsunamiArea[]): string {
  const grades = areas.map((area) => convertTsunamiGrade(area.grade));
  if (grades.includes('大津波警報')) return '大津波警報';
  if (grades.includes('津波警報')) return '津波警報';
  if (grades.includes('津波注意報')) return '津波注意報';
  return '津波予報';
}

export function generateTsunamiMessage(data: P2PQuakeTsunamiData): string {
  const issueTime = formatP2PDateTime(data.issue.time || data.time);
  const issueSource = data.issue.source || '気象庁';

  if (data.cancelled) {
    return appendSourceFooter(
      `🌊 津波情報\n\n` +
        `${issueTime}、${issueSource}の津波警報・注意報等は解除されました。\n` +
        `念のため沿岸部では安全確認を続けてください。`,
      P2P_SOURCE_FOOTER
    );
  }

  const areas = Array.isArray(data.areas) ? data.areas : [];
  const gradeCounts = new Map<string, number>();

  for (const area of areas) {
    const grade = convertTsunamiGrade(area.grade);
    gradeCounts.set(grade, (gradeCounts.get(grade) ?? 0) + 1);
  }

  const gradeSummary = Array.from(gradeCounts.entries())
    .map(([grade, count]) => `${grade} ${count}地域`)
    .join(' / ');

  let message = '🌊 津波情報を受信しました\n\n';
  message += `${issueTime}、${issueSource}から${highestTsunamiGrade(areas)}が発表されました。\n`;

  if (gradeSummary) {
    message += `区分: ${gradeSummary}\n`;
  }

  if (areas.length === 0) {
    message += '\n対象地域の詳細は確認できませんでした。';
    return appendSourceFooter(message, P2P_SOURCE_FOOTER);
  }

  message += '\n対象地域:\n';
  const displayAreas = areas.slice(0, 6);

  for (const area of displayAreas) {
    message += `・${formatTsunamiArea(area)}\n`;
  }

  if (areas.length > displayAreas.length) {
    message += `・他${areas.length - displayAreas.length}地域\n`;
    message += `${EXCERPT_NOTE}\n`;
  }

  message += '\n海岸や河口付近から離れ、自治体の避難情報に従ってください。';
  return appendSourceFooter(message, P2P_SOURCE_FOOTER);
}

export function formatTsunamiArea(area: TsunamiArea): string {
  const name = area.name || '名称不明';
  const grade = convertTsunamiGrade(area.grade);
  const details: string[] = [];

  if (area.immediate) {
    details.push('直ちに津波来襲と予測');
  }

  if (area.firstHeight?.condition) {
    details.push(area.firstHeight.condition);
  } else if (area.firstHeight?.arrivalTime) {
    details.push(`第1波: ${area.firstHeight.arrivalTime}`);
  }

  if (area.maxHeight?.description) {
    details.push(`予想高さ: ${area.maxHeight.description}`);
  } else if (typeof area.maxHeight?.value === 'number') {
    details.push(`予想高さ: ${area.maxHeight.value}m`);
  }

  if (details.length === 0) {
    return `${name} (${grade})`;
  }

  return `${name} (${grade}) ${details.join(' / ')}`;
}

export function convertTsunamiGrade(grade?: string): string {
  if (grade === 'MajorWarning') return '大津波警報';
  if (grade === 'Warning') return '津波警報';
  if (grade === 'Watch') return '津波注意報';
  return '不明';
}

/**
 * Wolfx/P2Pの `YYYY/MM/DD HH:mm:ss` はJSTだがタイムゾーンを持たない。
 * `new Date()` に直接渡すと実行環境のローカル時刻として解釈されるため、
 * 明示的に +09:00 として解釈する。ISO/RFC3339形式はそのまま扱う。
 */
export function parseJSTDateTime(value: string): Date {
  if (!value || typeof value !== 'string') {
    return new Date(Number.NaN);
  }

  if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(value)) {
    return new Date(value);
  }

  const match = value.match(
    /^(\d{4})[/-](\d{2})[/-](\d{2})[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/
  );
  if (!match) {
    return new Date(value);
  }

  const [, year, month, day, hour, minute, second = '00', fraction = ''] =
    match;
  const millis = fraction.padEnd(3, '0');
  return new Date(
    `${year}-${month}-${day}T${hour}:${minute}:${second}.${millis}+09:00`
  );
}

export function formatP2PDateTime(value: string): string {
  const parsed = parseJSTDateTime(value);

  if (isNaN(parsed.getTime())) {
    return `${value} JST`;
  }

  return formatJSTDateTime(parsed);
}

export function convertIntensityToNumber(
  intensity: string,
  log?: (message: string) => void
): number {
  // 入力検証
  if (!intensity || typeof intensity !== 'string') {
    log?.(`無効な震度文字列: ${intensity}`);
    return 0;
  }

  // 震度文字列を数値に変換 (互換性を保持しつつ処理)
  if (intensity.includes('7')) return 7;
  if (intensity.includes('6+') || intensity.includes('6強')) return 6;
  if (intensity.includes('6-') || intensity.includes('6弱')) return 6;
  if (intensity.includes('5+') || intensity.includes('5強')) return 5;
  if (intensity.includes('5-') || intensity.includes('5弱')) return 5;
  if (intensity.includes('4')) return 4;
  if (intensity.includes('3')) return 3;
  if (intensity.includes('2')) return 2;
  if (intensity.includes('1')) return 1;
  return 0;
}

export function convertIntensityDisplay(intensity: string): string {
  // -/+ を 弱/強 に変換して表示する (元のデータは変更しない)
  return intensity
    .replace('5-', '5弱')
    .replace('5+', '5強')
    .replace('6-', '6弱')
    .replace('6+', '6強');
}

const JMA_INTENSITY_COLORS: Record<string, string> = {
  '7': 'b40068',
  '6強': 'a50021',
  '6弱': 'ff2800',
  '5強': 'ff9900',
  '5弱': 'ffe600',
  '4': 'fae696',
  '3': '0041ff',
  '2': '00aaff',
  '1': 'f2f2ff',
};

const LIGHT_INTENSITY_TEXT_COLORS = new Set(['7', '6強', '3']);

/** 気象庁の震度配色を使ったMFMバッジ。観測点ではなく最大震度にだけ使う。 */
export function formatIntensityBadge(intensity: string): string {
  const display = convertIntensityDisplay(intensity);
  const color = JMA_INTENSITY_COLORS[display];
  if (!color) return `**震度${display}**`;

  const textColor = LIGHT_INTENSITY_TEXT_COLORS.has(display)
    ? 'ffffff'
    : '000000';
  return `$[bg.color=${color} $[fg.color=${textColor} **震度${display}**]]`;
}

export function formatJSTDateTime(date: Date): string {
  return (
    date.toLocaleString('ja-JP', {
      timeZone: 'Asia/Tokyo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }) + ' JST'
  );
}

export function randomChoice(items: string[]): string {
  const r = Math.floor(Math.random() * items.length);
  return items[r];
}

export function getEarthquakeMagnitude(data: WolfxEarthquakeData): number {
  const magnitude = data.Magnitude ?? data.Magunitude;
  return typeof magnitude === 'number' ? magnitude : Number.NaN;
}

export function formatEarthquakeMagnitude(data: WolfxEarthquakeData): string {
  const magnitude = getEarthquakeMagnitude(data);
  if (Number.isNaN(magnitude) || magnitude === 0) return '不明';
  if (data.isAssumption && magnitude === 1) return '1.0（仮定値）';
  return String(magnitude);
}

function isPlumOnlyReport(data: WolfxEarthquakeData): boolean {
  return data.CodeType?.includes('最大予測震度のみ') ?? false;
}

export function formatEarthquakeDepth(data: WolfxEarthquakeData): string {
  if (data.Depth === 0) return '不明';
  if ((data.isAssumption || isPlumOnlyReport(data)) && data.Depth === 10) {
    return '約10km（仮定値）';
  }
  return `約${data.Depth}km`;
}

export function generateEarthquakeMessage(
  data: WolfxEarthquakeData,
  isInitial: boolean,
  previous?: WolfxEarthquakeData
): string {
  let message = '';
  const intensityValue = convertIntensityToNumber(data.MaxIntensity);

  // 初回メッセージの場合のみ、震度に応じた反応を追加
  if (isInitial) {
    if (intensityValue < 4) {
      message += randomChoice([
        'ゆれ……',
        'ゆれ?',
        '地震ですかね？',
        '揺れそうな気がします！',
        'ゆ……？',
        'ゆ？',
        'ぽよん！',
        ':blobbounce:',
      ]);
    } else if (intensityValue === 4) {
      message += randomChoice(['ゆれ……！', '地震です！！', '結構揺れます！']);
    } else if (intensityValue === 5) {
      message += randomChoice([
        'ゆれます……！　おおきいです！！',
        'かなり揺れます！',
      ]);
    } else if (intensityValue === 6) {
      message += randomChoice(['大地震です！！', 'めちゃくちゃ揺れます！']);
    } else if (intensityValue >= 7) {
      message += randomChoice(['！！　大地震です！！']);
    }

    message += '\n\n──────────\n';
  }

  const announcedTime = formatJSTDateTime(parseJSTDateTime(data.AnnouncedTime));
  const eewKind = data.isWarn ? '緊急地震速報（警報）' : '緊急地震速報（予報）';
  message += `**${announcedTime}、気象庁 ${eewKind}を受信しました**\n\n`;
  message += `**震源地** ${data.Hypocenter}付近\n`;
  message += `**最大予測震度** ${formatIntensityBadge(data.MaxIntensity)}\n`;
  message += `**マグニチュード** ${formatEarthquakeMagnitude(data)}\n`;
  message += `**震源の深さ** ${formatEarthquakeDepth(data)}\n`;

  // 警報の場合は特別な表示
  if (data.isWarn) {
    message += `\n⚠️ 警報対象地域では強い揺れに警戒してください ⚠️\n`;
  }

  // 震源精度情報がある場合
  if (data.Accuracy) {
    const accuracyInfo: string[] = [];
    if (data.Accuracy.Epicenter && data.Accuracy.Epicenter !== '不明') {
      accuracyInfo.push(`震源: ${data.Accuracy.Epicenter}`);
    }
    if (data.Accuracy.Magnitude && data.Accuracy.Magnitude !== '不明') {
      accuracyInfo.push(`M: ${data.Accuracy.Magnitude}`);
    }
    if (data.Accuracy.Depth && data.Accuracy.Depth !== '不明') {
      accuracyInfo.push(`深さ: ${data.Accuracy.Depth}`);
    }

    if (accuracyInfo.length > 0) {
      message += `\n精度情報: ${accuracyInfo.join('、')}\n`;
    }
  }

  // 震度変更情報がある場合
  if (data.MaxIntChange && data.MaxIntChange.String) {
    // 震度表示を変換
    const convertedString = data.MaxIntChange.String.replace(
      '震度5-',
      '震度5弱'
    )
      .replace('震度5+', '震度5強')
      .replace('震度6-', '震度6弱')
      .replace('震度6+', '震度6強');

    message += `\n震度情報が変更されました: ${convertedString}\n`;
    if (data.MaxIntChange.Reason) {
      message += `変更理由: ${data.MaxIntChange.Reason}\n`;
    }
  }

  // 更新情報の追加（初回以外で表示）
  if (!isInitial && previous) {
    const lastData = previous;
    const updates: string[] = [];

    // マグニチュードの変化
    const lastMagnitude = getEarthquakeMagnitude(lastData);
    const magnitude = getEarthquakeMagnitude(data);
    if (
      Number.isFinite(lastMagnitude) &&
      Number.isFinite(magnitude) &&
      lastMagnitude !== magnitude
    ) {
      const diff = magnitude - lastMagnitude;
      const direction = diff > 0 ? '上方' : '下方';
      updates.push(
        `マグニチュード: ${lastMagnitude} → ${magnitude} (${direction}修正)`
      );
    }

    // 震源の深さの変化
    if (lastData.Depth !== data.Depth) {
      const diff = data.Depth - lastData.Depth;
      updates.push(
        `震源の深さ: ${lastData.Depth}km → ${data.Depth}km (${
          diff > 0 ? '深く' : '浅く'
        }修正)`
      );
    }

    // 震度の変化（MaxIntChangeとは別に、単純な前回との比較）
    if (lastData.MaxIntensity !== data.MaxIntensity) {
      updates.push(
        `震度: ${convertIntensityDisplay(
          lastData.MaxIntensity
        )} → ${convertIntensityDisplay(data.MaxIntensity)}`
      );
    }

    if (updates.length > 0) {
      message += '\n📊 前回からの更新情報:\n';
      updates.forEach((update) => {
        message += `・${update}\n`;
      });
    }
  }

  // 警戒地域情報がある場合
  if (data.WarnArea && data.WarnArea.length > 0) {
    message += `\n警戒地域:\n`;
    for (let i = 0; i < Math.min(data.WarnArea.length, 5); i++) {
      // 最大5地域まで表示
      const area = data.WarnArea[i];
      const lower = convertIntensityDisplay(area.Shindo2);
      const upper = convertIntensityDisplay(area.Shindo1);
      const range = lower === upper ? upper : `${lower}～${upper}`;
      const details = [area.Type, area.Arrive].filter(Boolean).join('・');
      message += `- ${area.Chiiki}: 震度${range} (${details})\n`;
    }
    if (data.WarnArea.length > 5) {
      message += `他${data.WarnArea.length - 5}地域...\n`;
      message += `${EXCERPT_NOTE}\n`;
    }
  }

  return appendSourceFooter(message, WOLFX_SOURCE_FOOTER);
}

export function generateEarthquakeInfoMessage(
  entry: WolfxEarthquakeListEntry
): string {
  const eventTime = formatJSTDateTime(
    parseJSTDateTime(entry.time_full || entry.time)
  );
  const lines = [
    `**【地震情報】${entry.Title}**`,
    '',
    `**発生時刻** ${eventTime}`,
    `**震源地** ${entry.location}`,
    `**最大震度** ${formatIntensityBadge(entry.shindo)}`,
    `**マグニチュード** ${entry.magnitude}`,
    `**震源の深さ** ${entry.depth}`,
  ];

  if (entry.info) {
    lines.push('', entry.info);
  }

  return appendSourceFooter(lines.join('\n'), WOLFX_SOURCE_FOOTER);
}

function tsunamiKindLabel(value?: string): string {
  if (value === 'None') return '津波の心配なし';
  if (value === 'Unknown') return '不明';
  if (value === 'Checking') return '調査中';
  if (value === 'NonEffective') return '若干の海面変動';
  if (value === 'Watch') return '津波注意報';
  if (value === 'Warning') return '津波予報（種類不明）';
  return value || '不明';
}

/** P2Pの震度値（10倍整数）を表示用文字列に変換する。 */
export function convertP2PScale(scale: number): string {
  const names: Record<number, string> = {
    10: '1',
    20: '2',
    30: '3',
    40: '4',
    45: '5弱',
    50: '5強',
    55: '6弱',
    60: '6強',
    70: '7',
  };
  return names[scale] ?? '不明';
}

export function generateP2PQuakeEarthquakeInfoMessage(
  data: P2PQuakeEarthquakeData
): string {
  const earthquake = data.earthquake;
  const hypocenter = earthquake.hypocenter;
  const eventTime = formatJSTDateTime(parseJSTDateTime(earthquake.time));
  const maxScale = convertP2PScale(earthquake.maxScale);
  const lines = [
    `**【地震情報】${data.issue.type === 'DetailScale' ? '震源・各地の震度' : '震源・震度情報'}**`,
    '',
    `**発生時刻** ${eventTime}`,
    `**震源地** ${hypocenter.name}`,
    `**最大震度** ${formatIntensityBadge(maxScale)}`,
    `**マグニチュード** ${hypocenter.magnitude < 0 ? '不明' : hypocenter.magnitude}`,
    `**震源の深さ** ${hypocenter.depth < 0 ? '不明' : hypocenter.depth === 0 ? 'ごく浅い' : `約${hypocenter.depth}km`}`,
    `**津波** ${tsunamiKindLabel(earthquake.domesticTsunami)}`,
  ];

  const points = [...(data.points ?? [])].sort((a, b) => b.scale - a.scale);
  if (points.length > 0) {
    lines.push('', '**主な観測点**');
    for (const point of points.slice(0, 8)) {
      lines.push(
        `- ${point.pref} ${point.addr}: 震度${convertP2PScale(point.scale)}`
      );
    }
    if (points.length > 8) {
      lines.push(`- ほか${points.length - 8}地点`, EXCERPT_NOTE);
    }
  }

  const comment = data.comments?.freeFormComment?.trim();
  if (comment) {
    lines.push('', comment);
  }

  if (data.issue.correct && data.issue.correct !== 'None') {
    lines.push('', `訂正情報: ${data.issue.correct}`);
  }

  return appendSourceFooter(lines.join('\n'), P2P_SOURCE_FOOTER);
}

const TSUNAMI_LEVEL_META: Record<
  string,
  { label: string; color: string; textColor: string; rank: number }
> = {
  major_warning: {
    label: '大津波警報',
    color: 'b40068',
    textColor: 'ffffff',
    rank: 5,
  },
  warning: {
    label: '津波警報',
    color: 'ff2800',
    textColor: '000000',
    rank: 4,
  },
  advisory: {
    label: '津波注意報',
    color: 'ff9900',
    textColor: '000000',
    rank: 3,
  },
  forecast: {
    label: '津波予報',
    color: '00aaff',
    textColor: '000000',
    rank: 2,
  },
  cleared: {
    label: '解除',
    color: 'f2f2ff',
    textColor: '000000',
    rank: 1,
  },
  none: {
    label: '津波なし',
    color: 'f2f2ff',
    textColor: '000000',
    rank: 0,
  },
};

function tsunamiLevelBadge(level: string): string {
  const meta = TSUNAMI_LEVEL_META[level] ?? {
    label: level,
    color: 'f2f2ff',
    textColor: '000000',
    rank: 0,
  };
  return `$[bg.color=${meta.color} $[fg.color=${meta.textColor} **${meta.label}**]]`;
}

function formatWaveTime(value?: string | null): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return undefined;
  return formatJSTDateTime(date).replace(' JST', '');
}

function formatTsunamiWave(area: WolfxTsunamiArea): string {
  const details: string[] = [];
  const maxWave = area.maxWave;
  if (maxWave?.text) {
    details.push(`予想高さ ${maxWave.text}`);
  } else if (typeof maxWave?.height === 'number') {
    details.push(`予想高さ ${maxWave.height}m`);
  }

  const firstWave = area.firstWave;
  if (firstWave?.condition) {
    details.push(firstWave.condition);
  } else {
    const time = formatWaveTime(firstWave?.time);
    if (time) details.push(`第1波 ${time}頃`);
  }

  return details.join(' / ');
}

function compactOfficialComment(text: string | undefined, maxLength = 420) {
  if (!text) return '';
  const sourceLines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  let compact = sourceLines.slice(0, 8).join('\n');
  const truncated = sourceLines.length > 8 || compact.length > maxLength;
  if (compact.length > maxLength) {
    compact = `${compact.slice(0, maxLength)}…`;
  }
  if (!truncated) return compact;
  return `${compact}\n${EXCERPT_NOTE}`;
}

function observationRows(data: WolfxTsunamiData): {
  rows: string[];
  total: number;
} {
  const rows: string[] = [];
  for (const observation of data.observations ?? []) {
    for (const area of observation.areas ?? []) {
      for (const station of area.stations ?? []) {
        const wave: WolfxTsunamiWave | undefined = station.maxWave;
        const height =
          wave?.text ??
          (typeof wave?.height === 'number' ? `${wave.height}m` : undefined);
        if (station.name && height) {
          rows.push(`${station.name}: ${height}`);
        } else if (station.name && station.firstWave?.condition) {
          rows.push(`${station.name}: ${station.firstWave.condition}`);
        }
      }
    }
  }
  return { rows: rows.slice(0, 5), total: rows.length };
}

export function generateWolfxTsunamiMessage(data: WolfxTsunamiData): string {
  const title = data.report?.title || '津波情報';
  const heading =
    data.status === 'cleared'
      ? '🌊 津波警報・注意報は解除されました'
      : data.status === 'forecast_only'
        ? '🌊 津波予報（若干の海面変動）'
        : `🌊 ${title}`;
  const lines = [`**${heading}**`];

  if (data.report?.issuedAt || data.report?.time) {
    const issuedAt = new Date(data.report.issuedAt || data.report.time || '');
    if (Number.isFinite(issuedAt.getTime())) {
      lines.push('', `**発表時刻** ${formatJSTDateTime(issuedAt)}`);
    }
  }

  const groups = new Map<string, WolfxTsunamiArea[]>();
  for (const area of data.areas ?? []) {
    if (!groups.has(area.level)) groups.set(area.level, []);
    groups.get(area.level)?.push(area);
  }

  const orderedGroups = [...groups.entries()].sort((a, b) => {
    const rankA = TSUNAMI_LEVEL_META[a[0]]?.rank ?? -1;
    const rankB = TSUNAMI_LEVEL_META[b[0]]?.rank ?? -1;
    return rankB - rankA;
  });

  if (orderedGroups.length > 0) {
    lines.push('', '**区分**');
    for (const [level, areas] of orderedGroups) {
      lines.push(`${tsunamiLevelBadge(level)} ${areas.length}地域`);
    }
  }

  const detailAreas = orderedGroups
    .filter(([level]) => level !== 'cleared')
    .flatMap(([, areas]) => areas)
    .slice(0, 8);
  if (detailAreas.length > 0) {
    lines.push('', '**沿岸地域**');
    for (const area of detailAreas) {
      const wave = formatTsunamiWave(area);
      lines.push(`- ${area.name}${wave ? `: ${wave}` : ''}`);
    }
    const total = orderedGroups
      .filter(([level]) => level !== 'cleared')
      .reduce((count, [, areas]) => count + areas.length, 0);
    if (total > detailAreas.length) {
      lines.push(`- ほか${total - detailAreas.length}地域`, EXCERPT_NOTE);
    }
  }

  const observations = observationRows(data);
  if (observations.rows.length > 0) {
    lines.push('', '**観測**');
    for (const row of observations.rows) lines.push(`- ${row}`);
    if (observations.total > observations.rows.length) {
      lines.push(
        `- ほか${observations.total - observations.rows.length}観測点`,
        EXCERPT_NOTE
      );
    }
  }

  const comment = compactOfficialComment(
    data.comments?.warning || data.comments?.forecast || data.text
  );
  if (comment) {
    lines.push('', comment);
  }

  return appendSourceFooter(lines.join('\n'), WOLFX_SOURCE_FOOTER);
}

const SPECIAL_EQ_PRODUCT_LABELS: Record<string, string> = {
  VYSE50: '南海トラフ地震臨時情報',
  VYSE51: '南海トラフ地震臨時情報（解説）',
  VYSE52: '南海トラフ地震関連解説情報',
  VYSE60: '北海道・三陸沖後発地震注意情報',
};

export function generateWolfxSpecialEqMessage(
  report: WolfxSpecialEqReport,
  appendix?: string
): string {
  const productLabel =
    SPECIAL_EQ_PRODUCT_LABELS[report.product ?? ''] ?? '特別地震情報';
  const title = report.title || report.label || productLabel;
  const lines = [`**⚠️ ${title}**`];

  if (report.time) {
    const date = new Date(report.time);
    if (Number.isFinite(date.getTime())) {
      lines.push('', `**発表時刻** ${formatJSTDateTime(date)}`);
    }
  }
  if (report.kind || report.code) {
    lines.push(
      `**種別** ${[report.kind, report.code].filter(Boolean).join(' / ')}`
    );
  }
  if (report.status === 'corrected') lines.push('**訂正報**');
  if (report.status === 'cancelled') lines.push('**取消報**');

  const body = compactOfficialComment(
    [report.text, report.notice, appendix, report.next]
      .filter(Boolean)
      .join('\n\n'),
    900
  );
  if (body) lines.push('', body);
  return appendSourceFooter(lines.join('\n'), WOLFX_SOURCE_FOOTER);
}
