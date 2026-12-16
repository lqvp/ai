import type { ModuleCapabilityRuntime } from '@/capabilities/runtime.js';
import type { Config } from '@/config/index.js';
import type { McpToolRuntime } from './mcp-tools.js';
import { exaContents, exaSearch } from '@/utils/exa.js';
import {
  kagiExtract,
  kagiFastGpt,
  kagiSearch,
  kagiSummarize,
} from '@/utils/kagi.js';
import {
  EXA_TOOL_READ,
  EXA_TOOL_SEARCH,
  KAGI_TOOL_FASTGPT,
  KAGI_TOOL_READ,
  KAGI_TOOL_SEARCH,
  KAGI_TOOL_SUMMARIZE,
  WEB_SOURCE_READ,
} from './constants.js';
import {
  buildMemoryToolSpecs,
  executeMemoryToolCall,
  MEMORY_TOOL_SEARCH,
  type MemoryToolContext,
} from './memory/memory-tools.js';
import {
  buildMisskeyToolSpecs,
  executeMisskeyToolCall,
  MISSKEY_TOOL_CREATE_REACTION,
  MISSKEY_TOOL_SEARCH_NOTES,
  MISSKEY_TOOL_SEARCH_USERS,
  MISSKEY_TOOL_SHOW_NOTE,
  MISSKEY_TOOL_USER_NOTES,
  type MisskeyToolContext,
} from './misskey-tools.js';
import type { WebToolContext } from './tool-context.js';
import type { OpenaiFunctionTool, OpenaiToolCall } from './types.js';

/** OpenAI 互換 API に送るツール定義と実行条件。 */
export type OpenaiToolRuntime = {
  tools: OpenaiFunctionTool[];
  hasAnyTool: boolean;
  maxRounds: number;
};

export type WebIntegrationConfigs = {
  exa?: Config['integrations']['exa'];
  kagi?: Config['integrations']['kagi'];
};

const MAX_OPENAI_TOOLS = 128;

export type BuildOpenaiToolsOptions = {
  allowWebTools?: boolean;
  allowMisskeyTools?: boolean;
  maxRounds?: number;
  moduleRuntime?: ModuleCapabilityRuntime | null;
  mcpRuntime?: McpToolRuntime | null;
  /** verified master限定の長期記憶検索。非masterでは渡さない。 */
  memoryTools?: MemoryToolContext | null;
};

function objectTool(
  name: string,
  description: string,
  properties: Record<string, unknown>,
  required: string[]
): OpenaiFunctionTool {
  return {
    type: 'function',
    function: {
      name,
      description,
      parameters: {
        type: 'object',
        properties,
        required,
      },
    },
  };
}

/**
 * Exa / Kagi / Misskey の設定から OpenAI 互換 API 用のツール定義を組み立てる。
 * 権限が許可されないツール群は定義自体を除外する。
 */
export function buildOpenaiTools(
  integrations: WebIntegrationConfigs | undefined,
  misskeyTools?: MisskeyToolContext | null,
  options: BuildOpenaiToolsOptions = {}
): OpenaiToolRuntime {
  const allowWebTools = options.allowWebTools ?? true;
  const allowMisskeyTools = options.allowMisskeyTools ?? true;

  const exaConfig = integrations?.exa;
  const exaEnabled = allowWebTools && exaConfig?.enabled === true;
  const exaApiKey = exaConfig?.apiKey;
  const exaSearchEnabled = exaConfig?.search?.enabled !== false;
  const exaReadEnabled = exaConfig?.read?.enabled !== false;
  const includeExaSearchTool = exaEnabled && exaSearchEnabled && !!exaApiKey;
  const includeExaReadTool = exaEnabled && exaReadEnabled && !!exaApiKey;

  const kagiConfig = integrations?.kagi;
  const kagiEnabled = allowWebTools && kagiConfig?.enabled === true;
  const kagiApiKey = kagiConfig?.apiKey;
  const includeKagiSearchTool =
    kagiEnabled && kagiConfig?.search?.enabled !== false && !!kagiApiKey;
  const includeKagiReadTool =
    kagiEnabled && kagiConfig?.read?.enabled !== false && !!kagiApiKey;
  const includeKagiFastGptTool =
    kagiEnabled && kagiConfig?.fastgpt?.enabled === true && !!kagiApiKey;
  const includeKagiSummarizeTool =
    kagiEnabled && kagiConfig?.summarizer?.enabled === true && !!kagiApiKey;

  const tools: OpenaiFunctionTool[] = [];
  if (includeExaSearchTool) {
    tools.push(
      objectTool(
        EXA_TOOL_SEARCH,
        'Exa でWeb検索を行い、上位の結果（タイトル/URL/ハイライト本文）を取得します。最新の話題や外部情報を参照したいときに使ってください。',
        {
          query: {
            type: 'string',
            description: '検索クエリ（自然文）',
          },
        },
        ['query']
      )
    );
  }
  if (includeExaReadTool) {
    tools.push(
      objectTool(
        EXA_TOOL_READ,
        '指定したURLの本文をExa Contentsで抽出します。記事やドキュメント本文を読みたいときに使ってください。',
        {
          url: {
            type: 'string',
            description: '読み取り対象のhttp/https URL',
          },
        },
        ['url']
      )
    );
  }

  if (includeKagiSearchTool) {
    tools.push(
      objectTool(
        KAGI_TOOL_SEARCH,
        'Kagi Search APIで高品質なWeb検索を行います。外部情報や最新情報が必要なときの第一選択です。複数サイトを比較する長めの調査では extractCount を1〜3指定して上位結果の本文も同時に取得してください（追加課金）。同じ情報源を何度も検索しないでください。',
        {
          query: {
            type: 'string',
            description: '検索クエリ（自然文）',
          },
          workflow: {
            type: 'string',
            enum: ['search', 'images', 'videos', 'news', 'podcasts'],
            description: '検索対象。省略時は search',
          },
          extractCount: {
            type: 'integer',
            minimum: 0,
            maximum: 10,
            description:
              '上位何件の本文を抽出するか。深い調査が必要なときだけ 1〜3 程度を指定。省略時は設定値',
          },
        },
        ['query']
      )
    );
  }
  if (includeKagiReadTool) {
    tools.push(
      objectTool(
        KAGI_TOOL_READ,
        '指定したURLをKagi Extract APIでMarkdown本文へ変換します。ユーザーがURLやYouTube動画を提示したときは検索より先にこれを使ってください。urlsには最大10件まとめて指定でき、複数サイト比較では必ず1回にまとめてください。従量課金されるため、本文が必要なURLに限定して使ってください。',
        {
          url: {
            type: 'string',
            description: '読み取り対象のhttps URL（1件の場合）',
          },
          urls: {
            type: 'array',
            items: { type: 'string' },
            maxItems: 10,
            description:
              '読み取り対象のhttps URL一覧（複数サイトを同時に読む場合、最大10件）',
          },
        },
        []
      )
    );
  }
  if (
    includeKagiReadTool ||
    includeExaReadTool ||
    includeKagiSearchTool ||
    includeExaSearchTool
  ) {
    tools.push(
      objectTool(
        WEB_SOURCE_READ,
        'この調査セッション内で取得済みの本文cacheを追加料金なしで読みます。記事・transcriptの続きや特定語句の周辺が必要なときは、同じURLを再取得/再検索せずこれを使ってください。全文を順番に読まず、queryや必要なoffsetだけを指定し、回答に十分なら追加読込をやめてください。',
        {
          sourceId: {
            type: 'string',
            description: 'Webツール結果に表示されたsourceId（例: S1）',
          },
          offset: {
            type: 'integer',
            minimum: 0,
            description: '読み始める文字位置。続きを読む場合に指定',
          },
          maxCharacters: {
            type: 'integer',
            minimum: 1,
            maximum: 8000,
            description: '取得する最大文字数（省略時4000）',
          },
          query: {
            type: 'string',
            description:
              '本文内で探したい語句。指定時は最初に一致した周辺を返す',
          },
        },
        ['sourceId']
      )
    );
  }

  if (includeKagiFastGptTool) {
    tools.push(
      objectTool(
        KAGI_TOOL_FASTGPT,
        'Kagi FastGPTでWeb検索を伴う回答と参照URLを取得します。回答は外部資料として扱い、最終返信は自分の言葉で組み立ててください。従量課金されます。',
        {
          query: {
            type: 'string',
            description: '調べたい質問（自然文）',
          },
        },
        ['query']
      )
    );
  }
  if (includeKagiSummarizeTool) {
    tools.push(
      objectTool(
        KAGI_TOOL_SUMMARIZE,
        '指定したURLをKagi Universal Summarizerで要約します。長文・PDF・YouTube等の要約に使えますが従量課金されるため必要時のみ使ってください。',
        {
          url: {
            type: 'string',
            description: '要約対象のhttp/https URL',
          },
        },
        ['url']
      )
    );
  }

  // Misskey 操作ツール（読み取り系は全ユーザー、リアクションはコンテキスト側の許可時のみ）
  if (allowMisskeyTools && misskeyTools) {
    tools.push(...buildMisskeyToolSpecs(misskeyTools));
  }

  // 長期記憶はmaster専用コンテキストが渡されたときだけ公開する。
  if (options.memoryTools) {
    tools.push(...buildMemoryToolSpecs());
  }

  if (options.moduleRuntime) {
    tools.push(...options.moduleRuntime.getToolSpecs());
  }
  if (options.mcpRuntime) {
    tools.push(...options.mcpRuntime.getToolSpecs());
  }

  const maxRoundsRaw = options.maxRounds;
  const parsedMaxRounds =
    typeof maxRoundsRaw === 'number' && !Number.isNaN(maxRoundsRaw)
      ? Math.floor(maxRoundsRaw)
      : 6;

  const cappedTools = tools.slice(0, MAX_OPENAI_TOOLS);
  return {
    tools: cappedTools,
    hasAnyTool: cappedTools.length > 0,
    maxRounds: Math.max(1, parsedMaxRounds),
  };
}

function parseObjectArguments(
  call: OpenaiToolCall,
  toolName: string
): Record<string, unknown> | string {
  try {
    const parsed = JSON.parse(call.function.arguments || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `Error: ${toolName} requires a JSON object argument.`;
    }
    return parsed as Record<string, unknown>;
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Error: ${toolName} arguments JSON parse failed: ${detail}`;
  }
}

export async function executeToolCall(
  call: OpenaiToolCall,
  integrations: WebIntegrationConfigs | undefined,
  misskeyTools?: MisskeyToolContext | null,
  allowedTools?: ReadonlySet<string>,
  webContext?: WebToolContext,
  moduleRuntime?: ModuleCapabilityRuntime | null,
  mcpRuntime?: McpToolRuntime | null,
  memoryTools?: MemoryToolContext | null
): Promise<string> {
  if (allowedTools && !allowedTools.has(call.function.name)) {
    return `Error: tool "${call.function.name}" is not allowed.`;
  }
  if (call.function.name === EXA_TOOL_SEARCH) {
    return executeExaSearchCall(call, integrations?.exa);
  }
  if (call.function.name === EXA_TOOL_READ) {
    return executeExaReadCall(call, integrations?.exa, webContext);
  }
  if (call.function.name === KAGI_TOOL_SEARCH) {
    return executeKagiSearchCall(call, integrations?.kagi, webContext);
  }
  if (call.function.name === KAGI_TOOL_READ) {
    return executeKagiReadCall(call, integrations?.kagi, webContext);
  }
  if (call.function.name === WEB_SOURCE_READ) {
    if (!webContext)
      return 'Error: web_source_read is not available in this context.';
    const args = parseObjectArguments(call, WEB_SOURCE_READ);
    if (typeof args === 'string') return args;
    return webContext.readSource(args);
  }
  if (call.function.name === KAGI_TOOL_FASTGPT) {
    return executeKagiFastGptCall(call, integrations?.kagi);
  }
  if (call.function.name === KAGI_TOOL_SUMMARIZE) {
    return executeKagiSummarizeCall(call, integrations?.kagi);
  }
  if (memoryTools && call.function.name === MEMORY_TOOL_SEARCH) {
    return executeMemoryToolCall(call, memoryTools);
  }
  // 無効化されたリアクションツールへの呼び出しもルーティングできるよう
  // 定義からではなく静的な名前一覧で判定する
  const misskeyToolNames = [
    MISSKEY_TOOL_SEARCH_NOTES,
    MISSKEY_TOOL_SHOW_NOTE,
    MISSKEY_TOOL_SEARCH_USERS,
    MISSKEY_TOOL_USER_NOTES,
    MISSKEY_TOOL_CREATE_REACTION,
  ];
  if (misskeyTools && misskeyToolNames.includes(call.function.name)) {
    return executeMisskeyToolCall(call.function.name, call, misskeyTools);
  }
  if (moduleRuntime?.hasTool(call.function.name)) {
    return moduleRuntime.execute(call);
  }
  if (mcpRuntime?.hasTool(call.function.name)) {
    return mcpRuntime.execute(call);
  }
  return `Error: unknown tool "${call.function.name}".`;
}

async function executeExaSearchCall(
  call: OpenaiToolCall,
  exaConfig: Config['integrations']['exa']
): Promise<string> {
  const args = parseObjectArguments(call, EXA_TOOL_SEARCH);
  if (typeof args === 'string') return args;

  if (typeof args.query !== 'string' || args.query.trim() === '') {
    return 'Error: exa_search requires a non-empty "query" string.';
  }

  if (!exaConfig?.apiKey) {
    return 'Error: exa apiKey is not configured (set [integrations.exa].apiKey).';
  }

  return await exaSearch(args.query, {
    apiKey: exaConfig.apiKey,
    maxResults: exaConfig?.search?.maxResults,
  });
}

async function executeExaReadCall(
  call: OpenaiToolCall,
  exaConfig: Config['integrations']['exa'],
  webContext?: WebToolContext
): Promise<string> {
  const args = parseObjectArguments(call, EXA_TOOL_READ);
  if (typeof args === 'string') return args;

  if (typeof args.url !== 'string' || args.url.trim() === '') {
    return 'Error: exa_read requires a non-empty "url" string.';
  }

  if (!exaConfig?.apiKey) {
    return 'Error: exa apiKey is not configured (set [integrations.exa].apiKey).';
  }

  return await exaContents(args.url, {
    apiKey: exaConfig.apiKey,
    maxCharacters: webContext ? 100_000 : exaConfig.read?.maxCharacters,
  });
}

function validateKagiConfig(
  kagiConfig: Config['integrations']['kagi'],
  feature: string
): string | null {
  if (!kagiConfig?.apiKey) {
    return `Error: kagi apiKey is not configured (set [integrations.kagi].apiKey).`;
  }
  if (kagiConfig.enabled !== true) {
    return `Error: kagi ${feature} is disabled by configuration.`;
  }
  return null;
}

function optionalKagiWorkflow(
  value: unknown
): 'search' | 'images' | 'videos' | 'news' | 'podcasts' | undefined {
  return value === 'images' ||
    value === 'videos' ||
    value === 'news' ||
    value === 'podcasts' ||
    value === 'search'
    ? value
    : undefined;
}

async function executeKagiSearchCall(
  call: OpenaiToolCall,
  kagiConfig: Config['integrations']['kagi'],
  webContext?: WebToolContext
): Promise<string> {
  const args = parseObjectArguments(call, KAGI_TOOL_SEARCH);
  if (typeof args === 'string') return args;
  if (typeof args.query !== 'string' || args.query.trim() === '') {
    return 'Error: kagi_search requires a non-empty "query" string.';
  }
  const disabled = validateKagiConfig(kagiConfig, 'search');
  if (disabled) return disabled;
  if (kagiConfig?.search?.enabled === false) {
    return 'Error: kagi search is disabled by configuration.';
  }

  return await kagiSearch(args.query, {
    apiKey: kagiConfig?.apiKey,
    maxResults: kagiConfig?.search?.maxResults,
    workflow:
      optionalKagiWorkflow(args.workflow) ?? kagiConfig?.search?.workflow,
    lensId: kagiConfig?.search?.lensId,
    region: kagiConfig?.search?.region,
    safeSearch: kagiConfig?.search?.safeSearch,
    timeoutSeconds: kagiConfig?.search?.timeoutSeconds,
    extractCount:
      typeof args.extractCount === 'number'
        ? args.extractCount
        : kagiConfig?.search?.extractCount,
    extractTimeoutSeconds: kagiConfig?.search?.extractTimeoutSeconds,
    extractMaxCharacters: webContext
      ? 20_000
      : kagiConfig?.search?.extractMaxCharacters,
  });
}

async function executeKagiReadCall(
  call: OpenaiToolCall,
  kagiConfig: Config['integrations']['kagi'],
  webContext?: WebToolContext
): Promise<string> {
  const args = parseObjectArguments(call, KAGI_TOOL_READ);
  if (typeof args === 'string') return args;
  const urls = [
    ...(typeof args.url === 'string' ? [args.url] : []),
    ...(Array.isArray(args.urls)
      ? args.urls.filter((url): url is string => typeof url === 'string')
      : []),
  ];
  if (urls.every((url) => url.trim() === '')) {
    return 'Error: kagi_read requires a non-empty "url" string or "urls" array.';
  }
  const disabled = validateKagiConfig(kagiConfig, 'read');
  if (disabled) return disabled;
  if (kagiConfig?.read?.enabled === false) {
    return 'Error: kagi read is disabled by configuration.';
  }

  return await kagiExtract(urls, {
    apiKey: kagiConfig?.apiKey,
    maxCharacters: webContext ? 100_000 : kagiConfig?.read?.maxCharacters,
    maxTotalCharacters: webContext
      ? 100_000
      : kagiConfig?.read?.maxTotalCharacters,
    timeoutSeconds: kagiConfig?.read?.timeoutSeconds,
  });
}

async function executeKagiFastGptCall(
  call: OpenaiToolCall,
  kagiConfig: Config['integrations']['kagi']
): Promise<string> {
  const args = parseObjectArguments(call, KAGI_TOOL_FASTGPT);
  if (typeof args === 'string') return args;
  if (typeof args.query !== 'string' || args.query.trim() === '') {
    return 'Error: kagi_fastgpt requires a non-empty "query" string.';
  }
  const disabled = validateKagiConfig(kagiConfig, 'fastgpt');
  if (disabled) return disabled;
  if (kagiConfig?.fastgpt?.enabled !== true) {
    return 'Error: kagi fastgpt is disabled by configuration.';
  }

  return await kagiFastGpt(args.query, {
    apiKey: kagiConfig?.apiKey,
    cache: kagiConfig?.fastgpt?.cache,
    maxCharacters: kagiConfig?.fastgpt?.maxCharacters,
  });
}

async function executeKagiSummarizeCall(
  call: OpenaiToolCall,
  kagiConfig: Config['integrations']['kagi']
): Promise<string> {
  const args = parseObjectArguments(call, KAGI_TOOL_SUMMARIZE);
  if (typeof args === 'string') return args;
  if (typeof args.url !== 'string' || args.url.trim() === '') {
    return 'Error: kagi_summarize requires a non-empty "url" string.';
  }
  const disabled = validateKagiConfig(kagiConfig, 'summarizer');
  if (disabled) return disabled;
  if (kagiConfig?.summarizer?.enabled !== true) {
    return 'Error: kagi summarizer is disabled by configuration.';
  }

  return await kagiSummarize(args.url, {
    apiKey: kagiConfig?.apiKey,
    engine: kagiConfig?.summarizer?.engine,
    summaryType: kagiConfig?.summarizer?.summaryType,
    targetLanguage: kagiConfig?.summarizer?.targetLanguage,
    cache: kagiConfig?.summarizer?.cache,
    maxCharacters: kagiConfig?.summarizer?.maxCharacters,
  });
}
