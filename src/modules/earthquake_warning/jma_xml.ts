import { XMLParser } from 'fast-xml-parser';
import {
  appendSourceFooter,
  EXCERPT_NOTE,
  formatJSTDateTime,
  JMA_SOURCE_FOOTER,
} from './format.js';

export interface JmaXmlFeedEntry {
  id: string;
  title: string;
  updated: string;
  url: string;
  product: string;
}

export interface JmaXmlReport {
  id: string;
  url: string;
  product: string;
  title: string;
  controlStatus?: string;
  reportDateTime?: string;
  eventId?: string;
  infoType?: string;
  serial?: string;
  originTime?: string;
  hypocenterName?: string;
  magnitude?: string;
  maxIntensity?: string;
  maxLongPeriod?: string;
  longPeriodAreas: string[];
  longPeriodAreaCount?: number;
  comments: string[];
  commentCount?: number;
  headlineText?: string;
  bodyText?: string;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  removeNSPrefix: true,
  trimValues: true,
  parseTagValue: false,
});

function arrayify<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

function text(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  if (
    value &&
    typeof value === 'object' &&
    typeof (value as { '#text'?: unknown })['#text'] === 'string'
  ) {
    return (value as { '#text': string })['#text'].trim();
  }
  return undefined;
}

function collectTextByKey(
  value: unknown,
  keyPattern: RegExp,
  output: string[]
): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectTextByKey(item, keyPattern, output);
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (keyPattern.test(key)) {
      const found = text(child);
      if (found) output.push(found);
    }
    collectTextByKey(child, keyPattern, output);
  }
}

function collectLongPeriodAreas(value: unknown, output: string[]): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) collectLongPeriodAreas(item, output);
    return;
  }
  const object = value as Record<string, unknown>;
  const name = text(object.Name);
  const lg =
    text(object.MaxLgInt) ??
    text(object.LgInt) ??
    text(object.MaxLongPeriod) ??
    text(object.LongPeriod);
  if (name && lg) {
    const row = `${name}: 長周期地震動階級${lg}`;
    if (!output.includes(row)) output.push(row);
  }
  for (const child of Object.values(object))
    collectLongPeriodAreas(child, output);
}

export function parseJmaXmlFeed(xml: string): JmaXmlFeedEntry[] {
  const parsed = parser.parse(xml) as {
    feed?: { entry?: unknown };
  };
  return arrayify(parsed.feed?.entry)
    .map((entry) => {
      const item = entry as Record<string, unknown>;
      const link = Array.isArray(item.link)
        ? item.link.find(
            (v) =>
              v &&
              typeof v === 'object' &&
              '@_type' in v &&
              v['@_type'] === 'application/xml'
          )
        : item.link;
      const url =
        text((link as Record<string, unknown> | undefined)?.['@_href']) ?? '';
      const product = url.match(/_(VXSE\d+|VTSE\d+|VYSE\d+)_/)?.[1] ?? '';
      return {
        id: text(item.id) ?? url,
        title: text(item.title) ?? '',
        updated: text(item.updated) ?? '',
        url,
        product,
      };
    })
    .filter((entry) => entry.url && entry.product);
}

function magnitudeText(value: unknown): string | undefined {
  const raw = text(value);
  if (raw !== 'NaN') return raw;
  if (value && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return text(object['@_description']) ?? '不明';
  }
  return '不明';
}

export function parseJmaXmlReport(
  xml: string,
  entry: JmaXmlFeedEntry
): JmaXmlReport {
  const parsed = parser.parse(xml) as { Report?: Record<string, unknown> };
  const report = parsed.Report ?? {};
  const control = (report.Control ?? {}) as Record<string, unknown>;
  const head = (report.Head ?? {}) as Record<string, unknown>;
  const body = (report.Body ?? {}) as Record<string, unknown>;
  const headline = (head.Headline ?? {}) as Record<string, unknown>;
  const earthquake = (body.Earthquake ?? {}) as Record<string, unknown>;
  const hypocenter = (earthquake.Hypocenter ?? {}) as Record<string, unknown>;
  const hypocenterArea = (hypocenter.Area ?? {}) as Record<string, unknown>;
  const intensity = (body.Intensity ?? {}) as Record<string, unknown>;
  const observation = (intensity.Observation ?? {}) as Record<string, unknown>;
  const commentsRoot = (body.Comments ?? {}) as Record<string, unknown>;

  const longPeriods: string[] = [];
  collectTextByKey(
    observation,
    /^(MaxLgInt|LgInt|MaxLongPeriod|LongPeriod)$/i,
    longPeriods
  );
  const longPeriodAreas: string[] = [];
  collectLongPeriodAreas(observation, longPeriodAreas);

  const comments: string[] = [];
  for (const key of ['ForecastComment', 'WarningComment', 'VarComment']) {
    for (const comment of arrayify(commentsRoot[key] as never)) {
      const value = text((comment as Record<string, unknown>)?.Text ?? comment);
      if (value && !comments.includes(value)) comments.push(value);
    }
  }

  return {
    id: entry.id,
    url: entry.url,
    product: entry.product,
    title: text(control.Title) ?? entry.title,
    controlStatus: text(control.Status),
    reportDateTime: text(head.ReportDateTime) ?? text(control.DateTime),
    eventId: text(head.EventID),
    infoType: text(head.InfoType),
    serial: text(head.Serial),
    originTime: text(earthquake.OriginTime),
    hypocenterName: text(hypocenterArea.Name),
    magnitude: magnitudeText(earthquake.Magnitude),
    maxIntensity: text(observation.MaxInt),
    maxLongPeriod: longPeriods[0],
    longPeriodAreas: longPeriodAreas.slice(0, 8),
    longPeriodAreaCount: longPeriodAreas.length,
    comments,
    commentCount: comments.length,
    headlineText: text(headline.Text),
    bodyText: text(body.Text),
  };
}

export function jmaXmlReportSignature(report: JmaXmlReport): string {
  return JSON.stringify(report);
}

export function isJmaXmlSupplementalReport(report: JmaXmlReport): boolean {
  if (report.controlStatus !== '通常') return false;

  return Boolean(
    ['VXSE61', 'VXSE62'].includes(report.product) ||
    report.maxLongPeriod ||
    report.longPeriodAreas.length > 0 ||
    report.infoType === '訂正' ||
    report.infoType === '取消'
  );
}

export function formatJmaXmlSupplementMessage(report: JmaXmlReport): string {
  const lines = [`**【地震情報】気象庁XML補足**`];
  if (report.infoType === '訂正') {
    lines[0] = '**【地震情報】訂正**';
  }
  if (report.infoType === '取消') {
    lines[0] = '**【地震情報】取消**';
  }

  if (report.reportDateTime) {
    const date = new Date(report.reportDateTime);
    if (Number.isFinite(date.getTime())) {
      lines.push('', `**発表時刻** ${formatJSTDateTime(date)}`);
    }
  }
  if (report.originTime) {
    const date = new Date(report.originTime);
    if (Number.isFinite(date.getTime())) {
      lines.push(`**発生時刻** ${formatJSTDateTime(date)}`);
    }
  }
  if (report.hypocenterName) lines.push(`**震源地** ${report.hypocenterName}`);
  if (report.magnitude) lines.push(`**マグニチュード** ${report.magnitude}`);
  if (report.maxIntensity) lines.push(`**最大震度** ${report.maxIntensity}`);
  if (report.maxLongPeriod) {
    lines.push(`**最大長周期地震動階級** ${report.maxLongPeriod}`);
  }

  if (report.longPeriodAreas.length > 0) {
    lines.push('', '**長周期地震動の観測地域**');
    for (const row of report.longPeriodAreas) lines.push(`- ${row}`);
    const omittedAreas =
      (report.longPeriodAreaCount ?? report.longPeriodAreas.length) -
      report.longPeriodAreas.length;
    if (omittedAreas > 0) lines.push(`- ほか${omittedAreas}地域`, EXCERPT_NOTE);
  }

  if (report.comments.length > 0) {
    lines.push('', ...report.comments.slice(0, 3));
    const omittedComments =
      (report.commentCount ?? report.comments.length) -
      Math.min(report.comments.length, 3);
    if (omittedComments > 0) lines.push(EXCERPT_NOTE);
  } else if (report.bodyText || report.headlineText) {
    lines.push('', report.bodyText || report.headlineText || '');
  }

  return appendSourceFooter(lines.join('\n'), JMA_SOURCE_FOOTER);
}
