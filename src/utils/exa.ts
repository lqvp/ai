import got from 'got';
import log from '@/utils/log.js';
import { isPrivateUrl } from '@/utils/private-url.js';

const EXA_TIMEOUT_MS = 30_000;
const EXA_SEARCH_ENDPOINT = 'https://api.exa.ai/search';
const EXA_CONTENTS_ENDPOINT = 'https://api.exa.ai/contents';
const EXA_DEFAULT_MAX_RESULTS = 5;
const EXA_DEFAULT_READ_MAX_CHARACTERS = 4000;
const EXA_MAX_READ_CHARACTERS = 5_000_000;
const EXA_MAX_RESULTS_LIMIT = 5;
const EXA_MIN_RESULTS_LIMIT = 1;

export type ExaSearchOptions = {
  apiKey?: string;
  maxResults?: number;
};

export type ExaContentsOptions = {
  apiKey?: string;
  maxCharacters?: number;
};

type ExaSearchResultItem = {
  url?: string;
  title?: string;
  text?: string;
  summary?: string;
  highlights?: string[];
};

type ExaSearchResponse = {
  results?: ExaSearchResultItem[];
};

type ExaContentsResultItem = {
  url?: string;
  title?: string;
  text?: string;
};

type ExaContentsResponse = {
  results?: ExaContentsResultItem[];
};

function clampMaxResults(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) {
    return EXA_DEFAULT_MAX_RESULTS;
  }
  const rounded = Math.floor(value);
  if (rounded < EXA_MIN_RESULTS_LIMIT) return EXA_MIN_RESULTS_LIMIT;
  if (rounded > EXA_MAX_RESULTS_LIMIT) return EXA_MAX_RESULTS_LIMIT;
  return rounded;
}

function formatExaError(err: unknown, source: string): string {
  if (err && typeof err === 'object' && 'response' in err) {
    const httpError = err as {
      response?: { statusCode?: number; statusMessage?: string };
      message?: string;
    };
    const code = httpError.response?.statusCode;
    const statusMessage = httpError.response?.statusMessage;
    if (typeof code === 'number') {
      const tail = statusMessage ? ` ${statusMessage}` : '';
      return `Error: exa API returned status ${code}${tail}`;
    }
    if (httpError.message) {
      return `Error: ${source} failed: ${httpError.message}`;
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return `Error: ${source} failed: ${message}`;
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}...` : value;
}

function clampReadMaxCharacters(value: number | undefined): number {
  if (value === undefined || Number.isNaN(value)) {
    return EXA_DEFAULT_READ_MAX_CHARACTERS;
  }
  const rounded = Math.floor(value);
  if (rounded < 1) return 1;
  if (rounded > EXA_MAX_READ_CHARACTERS) return EXA_MAX_READ_CHARACTERS;
  return rounded;
}

/**
 * Exa Contents API で URL の本文を抽出する。
 * cache miss 時は Exa 側の live crawl fallback に任せる。
 */
export async function exaContents(
  url: string,
  options: ExaContentsOptions = {}
): Promise<string> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return 'Error: invalid URL.';
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return 'Error: only http/https URLs are supported.';
  }
  if (isPrivateUrl(url)) {
    return 'Error: private or local URLs are not allowed.';
  }
  if (!options.apiKey) {
    return 'Error: exa contents requires an apiKey (configure [integrations.exa].apiKey).';
  }

  const maxCharacters = clampReadMaxCharacters(options.maxCharacters);

  try {
    const data = await got
      .post(EXA_CONTENTS_ENDPOINT, {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': options.apiKey,
        },
        json: {
          urls: [url],
          text: { maxCharacters },
        },
        timeout: { request: EXA_TIMEOUT_MS },
        responseType: 'json',
      })
      .json<ExaContentsResponse>();

    const item = data.results?.[0];
    const body = typeof item?.text === 'string' ? item.text.trim() : '';
    if (!item || body === '') {
      return 'exa contents returned no content.';
    }

    const title = item.title || '(no title)';
    const resultUrl = item.url || url;
    return `${title}
URL: ${resultUrl}
${body}`;
  } catch (err: unknown) {
    log('Error in exaContents');
    if (err instanceof Error) {
      log(`${err.name}
${err.message}
${err.stack}`);
    }
    return formatExaError(err, 'exaContents');
  }
}

export async function exaSearch(
  query: string,
  options: ExaSearchOptions = {}
): Promise<string> {
  if (!options.apiKey) {
    return 'Error: exa search requires an apiKey (configure [integrations.exa].apiKey).';
  }

  const trimmed = query.trim();
  if (!trimmed) {
    return 'Error: exa search query is empty.';
  }

  const numResults = clampMaxResults(options.maxResults);

  try {
    const data = await got
      .post(EXA_SEARCH_ENDPOINT, {
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': options.apiKey,
        },
        json: {
          query: trimmed,
          type: 'auto',
          numResults,
          contents: { highlights: true },
        },
        timeout: { request: EXA_TIMEOUT_MS },
        responseType: 'json',
      })
      .json<ExaSearchResponse>();

    const items = Array.isArray(data.results)
      ? data.results.slice(0, numResults)
      : [];
    if (items.length === 0) {
      return 'exa search returned no results.';
    }

    const blocks = items.map((item, index) => {
      const title = item.title || '(no title)';
      const url = item.url || '(no url)';
      const highlights = Array.isArray(item.highlights)
        ? item.highlights.filter(
            (h): h is string => typeof h === 'string' && h.length > 0
          )
        : [];
      let body: string;
      if (highlights.length > 0) {
        body = highlights.map((h) => truncate(h, 2000)).join('\n');
      } else if (typeof item.text === 'string' && item.text.length > 0) {
        body = truncate(item.text, 2000);
      } else if (typeof item.summary === 'string' && item.summary.length > 0) {
        body = truncate(item.summary, 2000);
      } else {
        body = '';
      }
      return `[${index + 1}] ${title}\nURL: ${url}${body ? `\n${body}` : ''}`;
    });

    return blocks.join('\n\n');
  } catch (err: unknown) {
    log('Error in exaSearch');
    if (err instanceof Error) {
      log(`${err.name}\n${err.message}\n${err.stack}`);
    }
    return formatExaError(err, 'exaSearch');
  }
}
