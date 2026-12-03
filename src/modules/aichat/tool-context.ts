import { KAGI_EXTRACT_PAGE_SEPARATOR } from '@/utils/kagi.js';

import type { OpenaiMessage, OpenaiToolCall } from './types.js';

export type CachedSource = {
  id: string;
  url?: string;
  title?: string;
  content: string;
};

const WEB_TOOL_NAMES = new Set([
  'exa_search',
  'exa_read',
  'kagi_search',
  'kagi_read',
  'kagi_fastgpt',
  'kagi_summarize',
  'web_source_read',
]);

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`
      )
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

export function canonicalToolCallKey(call: OpenaiToolCall): string {
  try {
    return `${call.function.name}:${stableStringify(JSON.parse(call.function.arguments || '{}'))}`;
  } catch {
    return `${call.function.name}:${call.function.arguments}`;
  }
}

function urlsIn(text: string): string[] {
  return [
    ...new Set([...text.matchAll(/https?:\/\/[^\s)\]"']+/g)].map((m) => m[0])),
  ];
}

function labeledUrlsIn(text: string): string[] {
  return [
    ...new Set(
      [...text.matchAll(/^URL:\s*(https?:\/\/[^\s)\]"']+)/gm)].map(
        (match) => match[1]
      )
    ),
  ];
}

function shortHash(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++)
    hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash.toString(36);
}

type SourceReadSpan = {
  sourceId: string;
  start: number;
  end: number;
};

function parseSourceReadSpan(text: string): SourceReadSpan | null {
  const match = text.match(
    /(?:^|\n)sourceId:\s*(S\d+)\s*\noffset:\s*(\d+)\s+\/ totalChars:\s*\d+\s+\/ nextOffset:\s*(\d+)/
  );
  if (!match) return null;
  const start = Number(match[2]);
  const end = Math.max(start, Number(match[3]));
  return { sourceId: match[1], start, end };
}

function readDisplaySectionLengths(
  rawResult: string,
  totalMaxCharacters: number
): number[] {
  const sections = rawResult.split(KAGI_EXTRACT_PAGE_SEPARATOR);
  const perSectionMaxCharacters = Math.max(
    800,
    Math.ceil(totalMaxCharacters / sections.length)
  );
  return sections.map((section) =>
    Math.min(section.length, perSectionMaxCharacters)
  );
}

function firstLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .find((line) => line !== '' && !line.startsWith('URL:')) ?? ''
  );
}

function truncateReadResultForDisplay(
  rawResult: string,
  totalMaxCharacters: number
): string {
  const sections = rawResult.split(KAGI_EXTRACT_PAGE_SEPARATOR);
  const perSectionMaxCharacters = Math.max(
    800,
    Math.ceil(totalMaxCharacters / sections.length)
  );
  return sections
    .map((section) =>
      section.length > perSectionMaxCharacters
        ? `${section.slice(0, perSectionMaxCharacters)}\n...[truncated for context; full text is cached]`
        : section
    )
    .join(KAGI_EXTRACT_PAGE_SEPARATOR);
}

function requestsIntegratedExtraction(call: OpenaiToolCall): boolean {
  try {
    const args = JSON.parse(call.function.arguments || '{}') as Record<
      string,
      unknown
    >;
    return typeof args.extractCount === 'number' && args.extractCount > 0;
  } catch {
    return false;
  }
}

export class WebToolContext {
  private readonly exactResults = new Map<string, string>();
  private readonly resultHashes = new Map<string, number>();
  private readonly seenUrls = new Set<string>();
  private readonly sources = new Map<string, CachedSource>();
  private readonly sourceCoverage = new Map<
    string,
    { start: number; end: number }[]
  >();
  private sourceCounter = 0;
  noProgressRounds = 0;

  isWebTool(name: string): boolean {
    return WEB_TOOL_NAMES.has(name);
  }

  cachedCall(call: OpenaiToolCall): string | null {
    if (!this.isWebTool(call.function.name)) return null;
    if (!this.exactResults.has(canonicalToolCallKey(call))) return null;
    if (call.function.name === 'web_source_read') {
      return '同一引数のcache読込は実行済みです。会話内の前回結果を参照し、別範囲を読むか最終回答してください。';
    }
    return '同一引数のツール呼び出しは実行済みです。外部APIは再実行していません。会話内の前回結果やsourceIdを参照し、別方針に切り替えるか最終回答してください。';
  }

  clearSourceReadExactResults(): void {
    for (const key of [...this.exactResults.keys()]) {
      if (key.startsWith('web_source_read:')) this.exactResults.delete(key);
    }
  }

  private addSourceCoverage(
    sourceId: string,
    start: number,
    end: number
  ): void {
    if (end <= start) return;
    const intervals = [
      ...(this.sourceCoverage.get(sourceId) ?? []),
      { start, end },
    ].sort((a, b) => a.start - b.start);
    const merged: { start: number; end: number }[] = [];
    for (const interval of intervals) {
      const last = merged.at(-1);
      if (last && interval.start <= last.end) {
        last.end = Math.max(last.end, interval.end);
      } else {
        merged.push({ ...interval });
      }
    }
    this.sourceCoverage.set(sourceId, merged);
  }

  private uncoveredSourceLength(
    sourceId: string,
    start: number,
    end: number
  ): number {
    if (end <= start) return 0;
    let covered = 0;
    for (const interval of this.sourceCoverage.get(sourceId) ?? []) {
      covered += Math.max(
        0,
        Math.min(end, interval.end) - Math.max(start, interval.start)
      );
    }
    return Math.max(0, end - start - covered);
  }

  cacheSource(content: string): CachedSource {
    const url = labeledUrlsIn(content)[0] ?? urlsIn(content)[0];
    const source: CachedSource = {
      id: `S${++this.sourceCounter}`,
      url,
      title: firstLine(content).slice(0, 160),
      content,
    };
    this.sources.set(source.id, source);
    return source;
  }

  cacheSources(
    content: string,
    options: { splitNumberedEntries?: boolean } = {}
  ): CachedSource[] {
    const parts = content.includes(KAGI_EXTRACT_PAGE_SEPARATOR)
      ? content.split(KAGI_EXTRACT_PAGE_SEPARATOR)
      : options.splitNumberedEntries
        ? content.split(
            /\n\n(?=(?:\[\d+\] |Interesting finds:|Interesting news:))/
          )
        : [content];
    return parts.map((part) => this.cacheSource(part));
  }

  getSource(id: string): CachedSource | undefined {
    return (
      this.sources.get(id.trim().toUpperCase()) ?? this.sources.get(id.trim())
    );
  }

  registerResult(
    call: OpenaiToolCall,
    rawResult: string
  ): { result: string; progress: boolean } {
    if (!this.isWebTool(call.function.name))
      return { result: rawResult, progress: true };
    const key = canonicalToolCallKey(call);
    const hash = shortHash(rawResult);
    const repeatCount = (this.resultHashes.get(hash) ?? 0) + 1;
    this.resultHashes.set(hash, repeatCount);
    const urls = labeledUrlsIn(rawResult);
    const newUrls = urls.filter((url) => !this.seenUrls.has(url));

    const isError = rawResult.startsWith('Error:');
    const isSearch = call.function.name.endsWith('_search');
    const isSourceRead = call.function.name === 'web_source_read';
    let progress = !isError && repeatCount === 1;
    let result = rawResult;
    let sourceReadSpan: SourceReadSpan | null = null;
    let sourceReadNewChars = 0;

    if (!isError && isSourceRead) {
      progress = false;
      sourceReadSpan = parseSourceReadSpan(rawResult);
      if (sourceReadSpan) {
        sourceReadNewChars = this.uncoveredSourceLength(
          sourceReadSpan.sourceId,
          sourceReadSpan.start,
          sourceReadSpan.end
        );
        progress = sourceReadNewChars > 0;
      }
    }

    if (
      !isError &&
      isSearch &&
      urls.length > 0 &&
      newUrls.length === 0 &&
      !requestsIntegratedExtraction(call)
    ) {
      progress = false;
      result =
        '検索結果はすべて既出でした。同じ方針の検索を繰り返さず、既読ソースの続きを読むか、検索語/対象を変えるか、十分なら最終回答してください。';
    } else if (!isError && !isSourceRead && repeatCount > 1) {
      progress = false;
      result =
        'このツール結果は前回と同じでした。同じ操作を繰り返さず、別方針に切り替えるか最終回答してください。';
    } else if (!isError && !isSourceRead) {
      const sources = this.cacheSources(rawResult, {
        splitNumberedEntries: isSearch,
      });
      const sourceIdList = [...new Set(sources.map((source) => source.id))];
      const sourceIds = sourceIdList.join(', ');
      const sourceLabel = sourceIdList.length === 1 ? 'sourceId' : 'sourceIds';
      const cachedChars = sources.reduce(
        (total, source) => total + source.content.length,
        0
      );
      const isRead = call.function.name.endsWith('_read');
      const displayResult = isRead
        ? truncateReadResultForDisplay(rawResult, 8000)
        : rawResult.length > 4000
          ? `${rawResult.slice(0, 4000)}\n...[truncated for context; full text is cached]`
          : rawResult;
      result = `${displayResult}\n\n[${sourceLabel}: ${sourceIds} / cachedChars: ${cachedChars}。続きや別箇所が必要なら sourceId を1件指定して web_source_read を使い、同じURLを再取得しないでください]`;

      if (isRead) {
        const displayLengths = readDisplaySectionLengths(rawResult, 8000);
        sources.forEach((source, index) => {
          this.addSourceCoverage(source.id, 0, displayLengths[index] ?? 0);
        });
      }
    } else if (!isError && isSourceRead && sourceReadSpan) {
      this.addSourceCoverage(
        sourceReadSpan.sourceId,
        sourceReadSpan.start,
        sourceReadSpan.end
      );
      const coverageNote =
        sourceReadNewChars === 0
          ? '新規部分なし（既読範囲です）'
          : `新規部分およそ${sourceReadNewChars}文字`;
      result = `${rawResult}\n\n[cache読込: ${coverageNote}。十分なら追加のcache読込をせず最終回答してください]`;
    }

    for (const url of labeledUrlsIn(result)) {
      this.seenUrls.add(url);
    }
    if (!isError) {
      this.exactResults.set(key, result);
    }
    return { result, progress };
  }

  finishRound(progress: boolean): number {
    this.noProgressRounds = progress ? 0 : this.noProgressRounds + 1;
    return this.noProgressRounds;
  }

  readSource(args: Record<string, unknown>): string {
    if (typeof args.sourceId !== 'string')
      return 'Error: web_source_read requires a "sourceId" string.';
    const source = this.getSource(args.sourceId);
    if (!source)
      return `Error: source "${args.sourceId}" is not available in this research session.`;
    const maxCharacters = Math.max(
      1,
      Math.min(
        8000,
        typeof args.maxCharacters === 'number'
          ? Math.floor(args.maxCharacters)
          : 4000
      )
    );
    const query = typeof args.query === 'string' ? args.query.trim() : '';
    if (query) {
      const lower = source.content.toLowerCase();
      const index = lower.indexOf(query.toLowerCase());
      if (index >= 0) {
        const start = Math.max(0, index - Math.floor(maxCharacters / 3));
        return `${source.title}\nURL: ${source.url ?? '(no url)'}\nsourceId: ${source.id}\noffset: ${start} / totalChars: ${source.content.length} / nextOffset: ${Math.min(source.content.length, start + maxCharacters)}\n${source.content.slice(start, start + maxCharacters)}`;
      }
    }
    const offset = Math.max(
      0,
      typeof args.offset === 'number' ? Math.floor(args.offset) : 0
    );
    if (offset >= source.content.length)
      return `sourceId ${source.id} has no more content at offset ${offset}.`;
    return `${source.title}\nURL: ${source.url ?? '(no url)'}\nsourceId: ${source.id}\noffset: ${offset} / totalChars: ${source.content.length} / nextOffset: ${Math.min(source.content.length, offset + maxCharacters)}\n${source.content.slice(offset, offset + maxCharacters)}`;
  }
}

export function compactOldToolMessages(
  messages: OpenaiMessage[],
  keepFull = 2
): number {
  const lastToolCallIndex = messages.findLastIndex(
    (message) => message.role === 'assistant' && !!message.tool_calls?.length
  );
  const boundary =
    lastToolCallIndex === -1 ? messages.length : lastToolCallIndex;
  const indexes = messages.flatMap((message, index) =>
    message.role === 'tool' && index < boundary ? [index] : []
  );
  let compacted = 0;
  for (const index of indexes.slice(
    0,
    Math.max(0, indexes.length - keepFull)
  )) {
    const message = messages[index];
    if (
      message.role !== 'tool' ||
      message.content.length <= 900 ||
      message.content.startsWith('[compacted tool result]')
    )
      continue;
    const cachedSourceIds = message.content.match(
      /\[sourceIds?: ([^\]/]+) \/ cachedChars:/
    )?.[1];
    const sourceReadSpan = parseSourceReadSpan(message.content);
    const sourceIds = cachedSourceIds ?? sourceReadSpan?.sourceId;
    if (!sourceIds) continue;
    const sourceLocation = sourceReadSpan
      ? ` offset=${sourceReadSpan.start} nextOffset=${sourceReadSpan.end}`
      : '';
    const urls = urlsIn(message.content).slice(0, 3).join(', ');
    const excerptInput =
      sourceReadSpan !== null
        ? (message.content.match(/nextOffset:\s*\d+\n([\s\S]*)$/)?.[1] ??
          message.content)
        : message.content;
    const excerpt = excerptInput.slice(0, 500).replace(/\s+/g, ' ').trim();
    message.content = `[compacted tool result] sourceId=${sourceIds}${sourceLocation}.${urls ? ` URLs: ${urls}.` : ''}\n要点が必要なら sourceId 付きの cache を query または offset 指定で読み直すか、直近結果を参照してください。冒頭: ${excerpt}...`;
    compacted++;
  }
  return compacted;
}
