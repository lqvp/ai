export interface ParsedToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export interface ParseToolCallsResult {
  toolCalls: ParsedToolCall[];
  cleanedContent: string;
}

export type ToolCallParserLogger = {
  warn: (message: string) => void;
};

export function ensureUniqueToolCallIds<T extends { id: string }>(
  calls: T[]
): T[] {
  const used = new Set<string>();
  return calls.map((call, index) => {
    const baseId = call.id || `call_${index}`;
    let id = baseId;
    let suffix = 1;
    while (used.has(id)) {
      id = `${baseId}_${suffix++}`;
    }
    used.add(id);
    return id === call.id ? call : { ...call, id };
  });
}

const TOOL_CALL_PREFIX = /^functions\.[a-zA-Z_][a-zA-Z0-9_]*:\d+\s*\{/;
const OPENING_CODE_FENCE_PATTERN = /^[ \t]{0,3}(`{3,})[^\r\n`]*\r?$/;
const CLOSING_CODE_FENCE_PATTERN = /^[ \t]{0,3}(`{3,})[ \t]*\r?$/;

function openingFenceLength(line: string): number | null {
  return OPENING_CODE_FENCE_PATTERN.exec(line)?.[1].length ?? null;
}

function closingFenceLength(line: string): number | null {
  return CLOSING_CODE_FENCE_PATTERN.exec(line)?.[1].length ?? null;
}

interface RawMatch {
  start: number;
  end: number;
  name: string;
  index: string;
  rawJson: string;
}

export function findMatchingBrace(content: string, jsonStart: number): number {
  let depth = 1;
  let inString = false;
  let escapeNext = false;

  for (let i = jsonStart + 1; i < content.length; i++) {
    const ch = content[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (inString) {
      if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function collectMatches(content: string): RawMatch[] {
  const regex = /functions\.([a-zA-Z_][a-zA-Z0-9_]*):(\d+)(\s*)\{/g;
  const matches: RawMatch[] = [];
  let result: RegExpExecArray | null = regex.exec(content);
  while (result !== null) {
    const fullMatch = result[0];
    if (!TOOL_CALL_PREFIX.test(fullMatch)) {
      result = regex.exec(content);
      continue;
    }
    const prefixLen = fullMatch.length;
    const jsonStart = result.index + prefixLen - 1;
    const jsonEnd = findMatchingBrace(content, jsonStart);
    if (jsonEnd === -1) {
      result = regex.exec(content);
      continue;
    }
    matches.push({
      start: result.index,
      end: jsonEnd,
      name: result[1],
      index: result[2],
      rawJson: content.substring(jsonStart, jsonEnd + 1),
    });
    result = regex.exec(content);
  }
  return matches;
}

function normalizeToolArguments(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value == null) return '{}';
  try {
    return JSON.stringify(value);
  } catch {
    return '{}';
  }
}

function toolCallFromJson(
  value: unknown,
  fallbackId: string
): ParsedToolCall | null {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return null;
  }
  const obj = value as {
    id?: unknown;
    name?: unknown;
    arguments?: unknown;
    function?: { name?: unknown; arguments?: unknown };
  };
  const name =
    typeof obj.function?.name === 'string'
      ? obj.function.name
      : typeof obj.name === 'string'
        ? obj.name
        : null;
  if (!name) return null;
  const args = obj.function ? obj.function.arguments : obj.arguments;
  return {
    id: typeof obj.id === 'string' && obj.id ? obj.id : fallbackId,
    type: 'function',
    function: {
      name,
      arguments: normalizeToolArguments(args),
    },
  };
}

function parseFullJsonToolCalls(content: string): ParseToolCallsResult | null {
  const trimmed = content.trim();
  if (!trimmed.startsWith('{') || !trimmed.includes('tool_calls')) return null;
  try {
    const parsed = JSON.parse(trimmed) as {
      content?: unknown;
      tool_calls?: unknown;
    };
    if (!Array.isArray(parsed.tool_calls)) return null;
    const toolCalls = parsed.tool_calls
      .map((entry, index) => toolCallFromJson(entry, `call_${index}`))
      .filter((entry): entry is ParsedToolCall => entry != null);
    return {
      toolCalls,
      cleanedContent:
        typeof parsed.content === 'string' ? parsed.content.trim() : '',
    };
  } catch {
    return null;
  }
}

function isJsonLikePrefix(text: string): boolean {
  let inString = false;
  let escapeNext = false;
  let token = '';

  const flushToken = (): boolean => {
    if (token === '') return true;
    const valid =
      /^(true|false|null)$/.test(token) ||
      /^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token);
    token = '';
    return valid;
  };

  for (const ch of text) {
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      if (!flushToken()) return false;
      inString = true;
      escapeNext = false;
    } else if (/[\s{}[\],:]/.test(ch)) {
      if (!flushToken()) return false;
    } else if (/[a-zA-Z0-9_+\-.]/.test(ch)) {
      token += ch;
    } else {
      return false;
    }
  }
  return flushToken();
}

function hasTopLevelToolCallsKey(jsonFragment: string): boolean {
  let depth = 0;
  let inString = false;
  let escapeNext = false;
  let stringStart = 0;

  for (let i = 0; i < jsonFragment.length; i++) {
    const ch = jsonFragment[i];
    if (inString) {
      if (escapeNext) {
        escapeNext = false;
      } else if (ch === '\\') {
        escapeNext = true;
      } else if (ch === '"') {
        inString = false;
        if (
          depth === 1 &&
          jsonFragment.slice(stringStart, i) === 'tool_calls'
        ) {
          const keyOpeningIndex = stringStart - 1;
          const jsonLikePrefix = isJsonLikePrefix(
            jsonFragment.slice(0, keyOpeningIndex)
          );
          let colonIndex = i + 1;
          while (/\s/.test(jsonFragment[colonIndex] ?? '')) colonIndex++;
          if (jsonLikePrefix && jsonFragment[colonIndex] === ':') return true;
        }
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      escapeNext = false;
      stringStart = i + 1;
    } else if (ch === '{' || ch === '[') {
      depth++;
    } else if (ch === '}' || ch === ']') {
      depth--;
      if (depth <= 0) return false;
    }
  }
  return false;
}

function isOpeningFenceLineAt(content: string, lineStart: number): boolean {
  const lines = content.slice(0, lineStart).split('\n');
  let openFenceLength: number | null = null;
  for (const line of lines) {
    if (openFenceLength == null) {
      openFenceLength = openingFenceLength(line);
    } else {
      const closeLength = closingFenceLength(line);
      if (closeLength != null && closeLength >= openFenceLength) {
        openFenceLength = null;
      }
    }
  }
  return openFenceLength == null;
}

function parseEmbeddedJsonToolCalls(content: string): ParseToolCallsResult {
  const matches: Array<{
    start: number;
    end: number;
    calls: ParsedToolCall[];
  }> = [];
  let fallbackIndex = 0;
  let scanIndex = 0;

  while (scanIndex < content.length) {
    const jsonStart = content.indexOf('{', scanIndex);
    if (jsonStart === -1) break;
    const jsonEnd = findMatchingBrace(content, jsonStart);
    if (jsonEnd === -1) {
      const rawFragment = content.substring(jsonStart);
      if (hasTopLevelToolCallsKey(rawFragment)) {
        let start = jsonStart;
        const lineStart = content.lastIndexOf('\n', jsonStart - 2) + 1;
        const precedingLine = content.slice(lineStart, jsonStart);
        if (
          OPENING_CODE_FENCE_PATTERN.test(
            precedingLine.replace(/\r?\n$/, '')
          ) &&
          isOpeningFenceLineAt(content, lineStart)
        ) {
          start = lineStart;
        }
        matches.push({ start, end: content.length - 1, calls: [] });
        break;
      }
      scanIndex = jsonStart + 1;
      continue;
    }

    const rawJson = content.substring(jsonStart, jsonEnd + 1);
    try {
      const parsed = JSON.parse(rawJson) as { tool_calls?: unknown };
      if (Object.prototype.hasOwnProperty.call(parsed, 'tool_calls')) {
        const calls = Array.isArray(parsed.tool_calls)
          ? parsed.tool_calls
              .map((entry) =>
                toolCallFromJson(entry, `call_json_${fallbackIndex++}`)
              )
              .filter((entry): entry is ParsedToolCall => entry != null)
          : [];
        matches.push({ start: jsonStart, end: jsonEnd, calls });
      }
      // 有効なJSONオブジェクトの内側は独立した埋め込みとして再走査しない。
      // これにより arguments 内の入れ子 tool_calls を誤検出しない。
      scanIndex = jsonEnd + 1;
    } catch {
      if (hasTopLevelToolCallsKey(rawJson)) {
        matches.push({ start: jsonStart, end: jsonEnd, calls: [] });
      }
      // 不正なJSONでも、対応する閉じ括弧までは一体化した断片として扱う。
      // 内側を再走査すると、壊れたデータ中の tool_calls を誤実行しうる。
      scanIndex = jsonEnd + 1;
    }
  }

  if (matches.length === 0) {
    return { toolCalls: [], cleanedContent: content };
  }

  let cleaned = content;
  const toolCalls: ParsedToolCall[] = [];
  for (let i = matches.length - 1; i >= 0; i--) {
    const entry = matches[i];
    toolCalls.unshift(...entry.calls);
    cleaned =
      cleaned.substring(0, entry.start) + cleaned.substring(entry.end + 1);
  }
  return { toolCalls, cleanedContent: cleaned.trim() };
}

function stripEmptyCodeFences(content: string): string {
  const lines = content.split('\n');
  const output: string[] = [];
  let pendingBlock: string[] = [];
  let openFenceLength: number | null = null;
  let hasBlockContent = false;

  for (const line of lines) {
    if (openFenceLength == null) {
      const openLength = openingFenceLength(line);
      if (openLength != null) {
        openFenceLength = openLength;
        hasBlockContent = false;
        pendingBlock = [line];
      } else {
        output.push(line);
      }
      continue;
    }

    pendingBlock.push(line);
    const closeLength = closingFenceLength(line);
    if (closeLength != null && closeLength >= openFenceLength) {
      if (hasBlockContent) output.push(...pendingBlock);
      pendingBlock = [];
      openFenceLength = null;
    } else if (line.trim() !== '') {
      hasBlockContent = true;
    }
  }

  if (pendingBlock.length > 0) output.push(...pendingBlock);
  return output.join('\n').trim();
}

function parseXmlToolCalls(content: string): ParseToolCallsResult {
  const regex = /<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/gi;
  const matches: Array<{
    start: number;
    end: number;
    call: ParsedToolCall | null;
    index: number;
  }> = [];
  let result: RegExpExecArray | null = regex.exec(content);
  let index = 0;
  while (result !== null) {
    let call: ParsedToolCall | null = null;
    try {
      call = toolCallFromJson(
        JSON.parse(result[1].trim()),
        `call_xml_${index}`
      );
    } catch {
      call = null;
    }
    matches.push({
      start: result.index,
      end: result.index + result[0].length - 1,
      call,
      index,
    });
    index++;
    result = regex.exec(content);
  }

  if (matches.length === 0) {
    return { toolCalls: [], cleanedContent: content };
  }

  let cleaned = content;
  const toolCalls: ParsedToolCall[] = [];
  for (let i = matches.length - 1; i >= 0; i--) {
    const entry = matches[i];
    if (entry.call) toolCalls.unshift(entry.call);
    cleaned =
      cleaned.substring(0, entry.start) + cleaned.substring(entry.end + 1);
  }
  return { toolCalls, cleanedContent: cleaned.trim() };
}

export function parseToolCallsFromContent(
  content: string,
  logger?: ToolCallParserLogger
): ParseToolCallsResult {
  if (!content) {
    return { toolCalls: [], cleanedContent: '' };
  }

  const fullJson = parseFullJsonToolCalls(content);
  if (fullJson) {
    return {
      toolCalls: ensureUniqueToolCallIds(fullJson.toolCalls),
      cleanedContent: stripEmptyCodeFences(fullJson.cleanedContent),
    };
  }

  const embeddedJsonParsed = parseEmbeddedJsonToolCalls(content);
  const xmlParsed = parseXmlToolCalls(embeddedJsonParsed.cleanedContent);
  const removedStructuredMarkup =
    embeddedJsonParsed.cleanedContent !== content ||
    xmlParsed.cleanedContent !== embeddedJsonParsed.cleanedContent;
  const contentWithoutXml = removedStructuredMarkup
    ? stripEmptyCodeFences(xmlParsed.cleanedContent)
    : xmlParsed.cleanedContent;
  const matches = collectMatches(contentWithoutXml);
  const toolCalls: ParsedToolCall[] = [
    ...embeddedJsonParsed.toolCalls,
    ...xmlParsed.toolCalls,
  ];

  if (matches.length === 0) {
    return {
      toolCalls: ensureUniqueToolCallIds(toolCalls),
      cleanedContent: contentWithoutXml,
    };
  }

  let cleaned = contentWithoutXml;
  const functionToolCalls: ParsedToolCall[] = [];

  for (let i = matches.length - 1; i >= 0; i--) {
    const entry = matches[i];
    let argumentsStr = entry.rawJson;
    try {
      JSON.parse(entry.rawJson);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      logger?.warn(
        `[parseToolCallsFromContent] failed to parse JSON for functions.${entry.name}:${entry.index}: ${detail}`
      );
      argumentsStr = '{}';
    }
    functionToolCalls.unshift({
      id: `call_${entry.index}`,
      type: 'function',
      function: {
        name: entry.name,
        arguments: argumentsStr,
      },
    });
    cleaned =
      cleaned.substring(0, entry.start) + cleaned.substring(entry.end + 1);
  }

  return {
    toolCalls: ensureUniqueToolCallIds([...functionToolCalls, ...toolCalls]),
    cleanedContent: stripEmptyCodeFences(cleaned).trim(),
  };
}
