import got from 'got';
import log from '@/utils/log.js';
import { isPrivateUrl } from '@/utils/private-url.js';

const KAGI_TIMEOUT_MS = 30_000;
const KAGI_LLM_TIMEOUT_MS = 120_000;
const KAGI_V1_ENDPOINT = 'https://kagi.com/api/v1';
const KAGI_V0_ENDPOINT = 'https://kagi.com/api/v0';
const KAGI_DEFAULT_MAX_RESULTS = 5;
const KAGI_MAX_RESULTS_LIMIT = 10;
const KAGI_MIN_RESULTS_LIMIT = 1;
const KAGI_DEFAULT_READ_MAX_CHARACTERS = 4000;
const KAGI_DEFAULT_READ_TOTAL_MAX_CHARACTERS = 8000;
const KAGI_MAX_READ_CHARACTERS = 100_000;
export const KAGI_EXTRACT_PAGE_SEPARATOR =
  '\n\n<!-- kagi-extract-page-break -->\n\n';
const KAGI_DEFAULT_SEARCH_EXTRACT_MAX_CHARACTERS = 4000;
const KAGI_DEFAULT_FASTGPT_MAX_CHARACTERS = 8000;

export type KagiSearchOptions = {
  apiKey?: string;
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

export type KagiExtractOptions = {
  apiKey?: string;
  maxCharacters?: number;
  maxTotalCharacters?: number;
  timeoutSeconds?: number;
};

export type KagiFastGptOptions = {
  apiKey?: string;
  cache?: boolean;
  maxCharacters?: number;
};

export type KagiSummarizeOptions = {
  apiKey?: string;
  engine?: 'cecil' | 'agnes' | 'daphne' | 'muriel';
  summaryType?: 'summary' | 'takeaway';
  targetLanguage?: string;
  cache?: boolean;
  maxCharacters?: number;
};

type KagiSearchResultItem = {
  url?: string;
  title?: string;
  snippet?: string;
  time?: string;
};

type KagiSearchResponse = {
  data?: {
    search?: KagiSearchResultItem[];
    image?: KagiSearchResultItem[];
    video?: KagiSearchResultItem[];
    podcast?: KagiSearchResultItem[];
    news?: KagiSearchResultItem[];
    interesting_news?: KagiSearchResultItem[];
    interesting_finds?: KagiSearchResultItem[];
  };
  error?: { msg?: string; message?: string }[];
};

type KagiExtractResponse = {
  data?: {
    url?: string;
    markdown?: string | null;
    error?: string;
  }[];
  error?: { msg?: string; message?: string }[];
};

type KagiFastGptResponse = {
  data?: {
    output?: string;
    tokens?: number;
    references?: { title?: string; snippet?: string; url?: string }[];
  };
  error?: { msg?: string; message?: string }[];
};

type KagiSummarizeResponse = {
  data?: {
    output?: string;
    tokens?: number;
  };
  error?: { msg?: string; message?: string }[];
};

function clampMaxResults(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) {
    return KAGI_DEFAULT_MAX_RESULTS;
  }
  const rounded = Math.floor(value);
  if (rounded < KAGI_MIN_RESULTS_LIMIT) return KAGI_MIN_RESULTS_LIMIT;
  if (rounded > KAGI_MAX_RESULTS_LIMIT) return KAGI_MAX_RESULTS_LIMIT;
  return rounded;
}

function clampExtractCount(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) return 0;
  const rounded = Math.floor(value);
  if (rounded < 0) return 0;
  if (rounded > 10) return 10;
  return rounded;
}

function clampMaxCharacters(
  value: number | undefined,
  defaultValue: number
): number {
  if (value === undefined || Number.isNaN(value)) return defaultValue;
  const rounded = Math.floor(value);
  if (rounded < 1) return 1;
  if (rounded > KAGI_MAX_READ_CHARACTERS) return KAGI_MAX_READ_CHARACTERS;
  return rounded;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function formatKagiError(err: unknown, source: string): string {
  if (err && typeof err === 'object' && 'response' in err) {
    const httpError = err as {
      response?: {
        statusCode?: number;
        statusMessage?: string;
        body?: unknown;
      };
      message?: string;
    };
    const code = httpError.response?.statusCode;
    const statusMessage = httpError.response?.statusMessage;
    if (typeof code === 'number') {
      const tail = statusMessage ? ` ${statusMessage}` : '';
      return `Error: kagi API returned status ${code}${tail}`;
    }
    if (httpError.message) {
      return `Error: ${source} failed: ${httpError.message}`;
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return `Error: ${source} failed: ${message}`;
}

function responseError(
  errors: { msg?: string; message?: string }[] | undefined,
  fallback: string
): string | null {
  if (!errors || errors.length === 0) return null;
  const detail = errors
    .map((error) => error.msg ?? error.message)
    .filter((message): message is string => typeof message === 'string')
    .join('; ');
  return `Error: kagi API error: ${detail || fallback}`;
}

function validatePublicHttpUrl(
  url: string,
  options: { httpsOnly?: boolean } = {}
): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Error: invalid URL.';
  }
  if (options.httpsOnly && parsed.protocol !== 'https:') {
    return 'Error: only https URLs are supported.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Error: only http/https URLs are supported.';
  }
  if (isPrivateUrl(url)) {
    return 'Error: private or local URLs are not allowed.';
  }
  return null;
}

function clientTimeoutMs(serverTimeoutSeconds: number | undefined): number {
  if (
    serverTimeoutSeconds === undefined ||
    Number.isNaN(serverTimeoutSeconds)
  ) {
    return KAGI_TIMEOUT_MS;
  }
  return Math.min(
    Math.max(Math.ceil(serverTimeoutSeconds + 5) * 1000, KAGI_TIMEOUT_MS),
    130_000
  );
}

function v1Headers(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
}

function v0Headers(apiKey: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bot ${apiKey}`,
  };
}

/**
 * Kagi Search API v1 で検索する。
 * Professional/Ultimate の検索無制限とは別に、API側は従量課金である点に注意。
 */
export async function kagiSearch(
  query: string,
  options: KagiSearchOptions = {}
): Promise<string> {
  if (!options.apiKey) {
    return 'Error: kagi search requires an apiKey (configure [integrations.kagi].apiKey).';
  }

  const trimmed = query.trim();
  if (!trimmed) return 'Error: kagi search query is empty.';

  const workflow = options.workflow ?? 'search';
  const limit = clampMaxResults(options.maxResults);
  const extractCount = clampExtractCount(options.extractCount);
  const extractMaxCharacters = clampMaxCharacters(
    options.extractMaxCharacters,
    KAGI_DEFAULT_SEARCH_EXTRACT_MAX_CHARACTERS
  );
  const filters: Record<string, unknown> = {};
  if (options.region) filters.region = options.region;
  if (options.safeSearch !== undefined)
    filters.safe_search = options.safeSearch;

  try {
    const data = await got
      .post(`${KAGI_V1_ENDPOINT}/search`, {
        headers: v1Headers(options.apiKey),
        json: {
          query: trimmed,
          workflow,
          limit,
          ...(options.lensId ? { lens_id: options.lensId } : {}),
          ...(Object.keys(filters).length > 0 ? { filters } : {}),
          ...(options.timeoutSeconds !== undefined
            ? { timeout: options.timeoutSeconds }
            : {}),
          ...(extractCount > 0
            ? {
                extract: {
                  count: extractCount,
                  ...(options.extractTimeoutSeconds !== undefined
                    ? { timeout: options.extractTimeoutSeconds }
                    : {}),
                },
              }
            : {}),
        },
        timeout: {
          request: Math.min(
            clientTimeoutMs(options.timeoutSeconds) +
              (extractCount > 0
                ? clientTimeoutMs(options.extractTimeoutSeconds)
                : 0),
            130_000
          ),
        },
        responseType: 'json',
      })
      .json<KagiSearchResponse>();

    const apiError = responseError(data.error, 'search failed');
    if (apiError) return apiError;

    const collectionByWorkflow = {
      search: data.data?.search,
      images: data.data?.image,
      videos: data.data?.video,
      news: data.data?.news,
      podcasts: data.data?.podcast,
    } as const;
    const items = (collectionByWorkflow[workflow] ?? data.data?.search ?? [])
      .filter((item) => item && typeof item === 'object')
      .slice(0, limit);

    const formatItems = (
      results: KagiSearchResultItem[],
      snippetMaxCharacters: (index: number) => number = () => 2000
    ) =>
      results
        .map((item, index) => {
          const title = item.title || '(no title)';
          const url = item.url || '(no url)';
          const time = item.time ? `\nTime: ${item.time}` : '';
          const snippet = item.snippet
            ? `\n${truncate(item.snippet, snippetMaxCharacters(index))}`
            : '';
          return `[${index + 1}] ${title}\nURL: ${url}${time}${snippet}`;
        })
        .join('\n\n');

    const seenUrls = new Set(
      items.map((item) => item.url).filter((url): url is string => !!url)
    );
    const uniqueExtras = (results: KagiSearchResultItem[] | undefined) => {
      const unique: KagiSearchResultItem[] = [];
      for (const item of results ?? []) {
        if (!item || typeof item !== 'object') continue;
        if (item.url && seenUrls.has(item.url)) continue;
        unique.push(item);
        if (item.url) seenUrls.add(item.url);
        if (unique.length === 2) break;
      }
      return unique;
    };
    const interestingFinds = uniqueExtras(data.data?.interesting_finds);
    const interestingNews = uniqueExtras(data.data?.interesting_news);
    if (
      items.length === 0 &&
      interestingFinds.length === 0 &&
      interestingNews.length === 0
    ) {
      return 'kagi search returned no results.';
    }

    return [
      formatItems(items, (index) =>
        extractCount > 0 && index < extractCount ? extractMaxCharacters : 2000
      ),
      interestingFinds.length > 0
        ? `Interesting finds:\n${formatItems(interestingFinds)}`
        : '',
      interestingNews.length > 0
        ? `Interesting news:\n${formatItems(interestingNews)}`
        : '',
    ]
      .filter((section) => section !== '')
      .join('\n\n');
  } catch (err: unknown) {
    log('Error in kagiSearch');
    if (err instanceof Error) log(`${err.name}\n${err.message}\n${err.stack}`);
    return formatKagiError(err, 'kagiSearch');
  }
}

/** Kagi Extract API v1 で URL群 の本文Markdownを抽出する。1回で最大10件。 */
export async function kagiExtract(
  urlOrUrls: string | string[],
  options: KagiExtractOptions = {}
): Promise<string> {
  const inputUrls = Array.isArray(urlOrUrls) ? urlOrUrls : [urlOrUrls];
  const urls = [...new Set(inputUrls.map((url) => url.trim()))].filter(
    (url) => url !== ''
  );
  if (urls.length === 0)
    return 'Error: kagi extract requires at least one URL.';
  if (urls.length > 10) return 'Error: kagi extract accepts at most 10 URLs.';

  for (const url of urls) {
    const invalid = validatePublicHttpUrl(url, { httpsOnly: true });
    if (invalid) return invalid;
  }
  if (!options.apiKey) {
    return 'Error: kagi extract requires an apiKey (configure [integrations.kagi].apiKey).';
  }

  const maxCharacters = clampMaxCharacters(
    options.maxCharacters,
    KAGI_DEFAULT_READ_MAX_CHARACTERS
  );
  const maxTotalCharacters = clampMaxCharacters(
    options.maxTotalCharacters,
    KAGI_DEFAULT_READ_TOTAL_MAX_CHARACTERS
  );

  try {
    const data = await got
      .post(`${KAGI_V1_ENDPOINT}/extract`, {
        headers: v1Headers(options.apiKey),
        json: {
          pages: urls.map((url) => ({ url })),
          ...(options.timeoutSeconds !== undefined
            ? { timeout: options.timeoutSeconds }
            : {}),
        },
        timeout: { request: clientTimeoutMs(options.timeoutSeconds) },
        responseType: 'json',
      })
      .json<KagiExtractResponse>();

    const apiError = responseError(data.error, 'extract failed');
    if (apiError) return apiError;

    const items = data.data ?? [];
    if (items.length === 0) return 'kagi extract returned no content.';

    const perPageMaxCharacters =
      items.length === 1
        ? maxCharacters
        : Math.max(
            1,
            Math.min(
              maxCharacters,
              Math.floor(maxTotalCharacters / items.length)
            )
          );
    const pages = items.map((item, index) => {
      const pageUrl = item.url || urls[index] || '(no url)';
      if (item.error) {
        return `URL: ${pageUrl}\nError: kagi extract failed for URL: ${item.error}`;
      }
      const body =
        typeof item.markdown === 'string' ? item.markdown.trim() : '';
      if (body === '')
        return `URL: ${pageUrl}\nkagi extract returned no content.`;
      return `URL: ${pageUrl}\n${truncate(body, perPageMaxCharacters)}`;
    });

    return pages.join(KAGI_EXTRACT_PAGE_SEPARATOR);
  } catch (err: unknown) {
    log('Error in kagiExtract');
    if (err instanceof Error) log(`${err.name}\n${err.message}\n${err.stack}`);
    return formatKagiError(err, 'kagiExtract');
  }
}

/** legacy v0 FastGPT。Kagi側が検索・回答・参照URL生成まで行う。 */
export async function kagiFastGpt(
  query: string,
  options: KagiFastGptOptions = {}
): Promise<string> {
  if (!options.apiKey) {
    return 'Error: kagi fastgpt requires an apiKey (configure [integrations.kagi].apiKey).';
  }
  const trimmed = query.trim();
  if (!trimmed) return 'Error: kagi fastgpt query is empty.';

  try {
    const data = await got
      .post(`${KAGI_V0_ENDPOINT}/fastgpt`, {
        headers: v0Headers(options.apiKey),
        json: {
          query: trimmed,
          cache: options.cache ?? true,
          web_search: true,
        },
        timeout: { request: KAGI_LLM_TIMEOUT_MS },
        responseType: 'json',
      })
      .json<KagiFastGptResponse>();

    const apiError = responseError(data.error, 'fastgpt failed');
    if (apiError) return apiError;

    const output = data.data?.output?.trim();
    if (!output) return 'kagi fastgpt returned no answer.';

    const maxCharacters = clampMaxCharacters(
      options.maxCharacters,
      KAGI_DEFAULT_FASTGPT_MAX_CHARACTERS
    );
    const references = (data.data?.references ?? [])
      .filter((reference) => reference.url || reference.title)
      .slice(0, 5)
      .map((reference, index) => {
        const title = reference.title || '(no title)';
        const url = reference.url || '(no url)';
        return `[${index + 1}] ${title}\nURL: ${url}`;
      });
    const tokenLine =
      typeof data.data?.tokens === 'number'
        ? `\nTokens: ${data.data.tokens}`
        : '';
    return `${truncate(output, maxCharacters)}${tokenLine}${
      references.length > 0 ? `\n\nReferences:\n${references.join('\n')}` : ''
    }`;
  } catch (err: unknown) {
    log('Error in kagiFastGpt');
    if (err instanceof Error) log(`${err.name}\n${err.message}\n${err.stack}`);
    return formatKagiError(err, 'kagiFastGpt');
  }
}

/** legacy v0 Universal Summarizer。URL 自体をKagiへ渡して要約する。 */
export async function kagiSummarize(
  url: string,
  options: KagiSummarizeOptions = {}
): Promise<string> {
  const invalid = validatePublicHttpUrl(url);
  if (invalid) return invalid;
  if (!options.apiKey) {
    return 'Error: kagi summarizer requires an apiKey (configure [integrations.kagi].apiKey).';
  }

  try {
    const data = await got
      .post(`${KAGI_V0_ENDPOINT}/summarize`, {
        headers: v0Headers(options.apiKey),
        json: {
          url,
          engine: options.engine ?? 'cecil',
          summary_type: options.summaryType ?? 'summary',
          ...(options.targetLanguage
            ? { target_language: options.targetLanguage }
            : {}),
          cache: options.cache ?? true,
        },
        timeout: { request: KAGI_LLM_TIMEOUT_MS },
        responseType: 'json',
      })
      .json<KagiSummarizeResponse>();

    const apiError = responseError(data.error, 'summarize failed');
    if (apiError) return apiError;

    const output = data.data?.output?.trim();
    if (!output) return 'kagi summarizer returned no summary.';
    const tokenLine =
      typeof data.data?.tokens === 'number'
        ? `\nTokens: ${data.data.tokens}`
        : '';
    const maxCharacters = clampMaxCharacters(
      options.maxCharacters,
      KAGI_DEFAULT_FASTGPT_MAX_CHARACTERS
    );
    return `URL: ${url}\n${truncate(output, maxCharacters)}${tokenLine}`;
  } catch (err: unknown) {
    log('Error in kagiSummarize');
    if (err instanceof Error) log(`${err.name}\n${err.message}\n${err.stack}`);
    return formatKagiError(err, 'kagiSummarize');
  }
}
