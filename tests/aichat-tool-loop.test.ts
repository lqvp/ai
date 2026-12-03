import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const kagiMocks = vi.hoisted(() => ({
  searchResponseForQuery: undefined as ((query: string) => unknown) | undefined,
}));

vi.mock('got', async () => {
  const actual = await vi.importActual<typeof import('got')>('got');
  return {
    default: {
      post: vi.fn((url: unknown, options?: { json?: { query?: unknown } }) => {
        if (String(url).includes('kagi.com')) {
          return {
            json: async () =>
              kagiMocks.searchResponseForQuery?.(
                String(options?.json?.query ?? '')
              ) ?? {},
          };
        }
        return (
          actual.default.post as unknown as (
            url: unknown,
            options: unknown
          ) => unknown
        )(url, options);
      }),
    },
  };
});

import { initConfig } from '../src/config/index.js';
import { genTextByOpenaiDetailed } from '../src/modules/aichat/providers/openai.js';
import { resolveTestConfig } from './test-config.js';

let server: Server;
let baseUrl = '';
let memoryDir = '';
let openaiResponseMessages: Array<Record<string, unknown>> = [];
let openaiRequestBodies: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      openaiRequestBodies.push(
        JSON.parse(Buffer.concat(chunks).toString('utf8'))
      );
      const next = openaiResponseMessages.shift() ?? {};
      const { __status, __error, ...message } = next;
      const status = typeof __status === 'number' ? __status : 200;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify(
          status === 200
            ? { choices: [{ message }] }
            : { error: { message: __error ?? 'mock llm error' } }
        )
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  memoryDir = mkdtempSync(join(tmpdir(), 'ai-openai-tool-loop-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(memoryDir, { recursive: true, force: true });
});

beforeEach(() => {
  openaiResponseMessages = [];
  openaiRequestBodies = [];
  vi.clearAllMocks();
  kagiMocks.searchResponseForQuery = undefined;
});

it('allows retrying failed cache reads but stops stagnant research at the soft round limit', async () => {
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      aichat: { tools: { maxRounds: 2 } },
      exa: { enabled: true, apiKey: 'exa-key' },
    })
  );
  const sourceReadCall = {
    id: 'call_source_read',
    type: 'function',
    function: {
      name: 'web_source_read',
      arguments: '{"sourceId":"S404"}',
    },
  };
  openaiResponseMessages = [
    { content: '', tool_calls: [sourceReadCall] },
    { content: '', tool_calls: [sourceReadCall] },
    { content: '調査を打ち切って回答します' },
  ];

  const res = await genTextByOpenaiDetailed(
    {
      question: '調べて',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: true,
    },
    [],
    undefined,
    {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
    }
  );

  expect(res).toEqual({
    text: '調査を打ち切って回答します',
    metadataSuffix: '',
  });
  expect(openaiRequestBodies).toHaveLength(3);
  const secondRequestMessages = openaiRequestBodies[1].messages as Array<
    Record<string, unknown>
  >;
  const firstToolMessage = secondRequestMessages.find(
    (message) => message.role === 'tool'
  );
  expect(String(firstToolMessage?.content)).toContain(
    'source "S404" is not available'
  );
  const finalRequest = openaiRequestBodies[2];
  expect(finalRequest.tool_choice).toBe('none');
  const finalMessages = JSON.stringify(finalRequest.messages);
  expect(finalMessages).not.toContain('同一引数のツール呼び出しは実行済みです');
  expect(
    finalMessages.match(/source \\\"S404\\\" is not available/g)
  ).toHaveLength(2);
  expect(finalMessages).toContain('新しい情報が得られていません');
});

it('does not compact tool evidence immediately before the final answer', async () => {
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      aichat: { tools: { maxRounds: 2 } },
      kagi: {
        enabled: true,
        apiKey: 'kagi-key',
        search: { maxResults: 1 },
      },
    })
  );
  const queries = ['alpha', 'beta', 'gamma'];
  const makeCalls = (round: string) =>
    queries.map((query) => ({
      id: `call_${round}_${query}`,
      type: 'function',
      function: {
        name: 'kagi_search',
        arguments: JSON.stringify({ query }),
      },
    }));
  openaiResponseMessages = [
    { content: '', tool_calls: makeCalls('first') },
    { content: '', tool_calls: makeCalls('second') },
    { content: '証拠を保持したまま回答します' },
  ];
  kagiMocks.searchResponseForQuery = (query) => ({
    data: {
      search: [
        {
          title: `Title ${query}`,
          url: `https://example.com/${query}`,
          snippet: `${'x'.repeat(1200)} EVIDENCE-${query}`,
        },
      ],
    },
  });

  const res = await genTextByOpenaiDetailed(
    {
      question: '調べて',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: true,
    },
    [],
    undefined,
    {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
    }
  );

  expect(res).toEqual({
    text: '証拠を保持したまま回答します',
    metadataSuffix: '',
  });
  expect(openaiRequestBodies).toHaveLength(3);
  const finalMessages = JSON.stringify(openaiRequestBodies[2].messages);
  expect(finalMessages).toContain('EVIDENCE-alpha');
  expect(finalMessages).not.toContain('[compacted tool result]');
});

it('compacts old evidence and retries when the final answer exceeds the input limit', async () => {
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      aichat: { tools: { maxRounds: 2 } },
      kagi: {
        enabled: true,
        apiKey: 'kagi-key',
        search: { maxResults: 1 },
      },
    })
  );
  const queries = ['alpha', 'beta', 'gamma'];
  const makeCalls = (round: string) =>
    queries.map((query) => ({
      id: `call_retry_${round}_${query}`,
      type: 'function',
      function: {
        name: 'kagi_search',
        arguments: JSON.stringify({ query }),
      },
    }));
  openaiResponseMessages = [
    { content: '', tool_calls: makeCalls('first') },
    { content: '', tool_calls: makeCalls('second') },
    { __status: 413, __error: 'context length exceeded' },
    { content: '圧縮した根拠で回答します' },
  ];
  kagiMocks.searchResponseForQuery = (query) => ({
    data: {
      search: [
        {
          title: `Title ${query}`,
          url: `https://example.com/${query}`,
          snippet: `${'x'.repeat(1200)} EVIDENCE-${query}`,
        },
      ],
    },
  });

  const res = await genTextByOpenaiDetailed(
    {
      question: '調べて',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: true,
    },
    [],
    undefined,
    {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
    }
  );

  expect(res).toEqual({
    text: '圧縮した根拠で回答します',
    metadataSuffix: '',
  });
  expect(openaiRequestBodies).toHaveLength(4);
  const failedFinalMessages = JSON.stringify(openaiRequestBodies[2].messages);
  expect(failedFinalMessages).toContain('EVIDENCE-alpha');
  const retriedFinalMessages = JSON.stringify(openaiRequestBodies[3].messages);
  expect(retriedFinalMessages).toContain('[compacted tool result]');
  expect(retriedFinalMessages).not.toContain('EVIDENCE-alpha');
});

it('exposes MCP tools to the OpenAI tool loop and routes their execution', async () => {
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      aichat: { tools: { maxRounds: 2 } },
    })
  );

  const execute = vi.fn(
    async () =>
      '{"status":"ok","content":[{"type":"text","text":"mcp result"}]}'
  );
  const mcpRuntime = {
    getToolSpecs: () => [
      {
        type: 'function' as const,
        function: {
          name: 'mcp__fake__echo',
          description: 'fake echo',
          parameters: {
            type: 'object' as const,
            properties: { text: { type: 'string' } },
            required: ['text'],
          },
        },
      },
    ],
    hasTool: (name: string) => name === 'mcp__fake__echo',
    execute,
    getToolCount: () => 1,
    getServerNames: () => ['fake'],
  };
  const createRuntime = vi.fn(async () => mcpRuntime);
  const toolCall = {
    id: 'mcp_call_1',
    type: 'function',
    function: {
      name: 'mcp__fake__echo',
      arguments: '{"text":"hello"}',
    },
  };
  openaiResponseMessages = [
    { content: '', tool_calls: [toolCall] },
    { content: 'MCPの結果を返します' },
  ];

  const res = await genTextByOpenaiDetailed(
    {
      question: 'echoして',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
    },
    [],
    undefined,
    {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMcpToolRuntimeProvider: () => ({ createRuntime }),
    }
  );

  expect(res).toEqual({
    text: 'MCPの結果を返します',
    metadataSuffix: '',
  });
  expect(createRuntime).toHaveBeenCalledWith({
    isMaster: false,
    hasThirdPartyContext: false,
  });
  expect(execute).toHaveBeenCalledWith(toolCall);
  const firstTools = openaiRequestBodies[0].tools as Array<{
    function: { name: string };
  }>;
  expect(firstTools.map((tool) => tool.function.name)).toContain(
    'mcp__fake__echo'
  );
  const secondMessages = JSON.stringify(openaiRequestBodies[1].messages);
  expect(secondMessages).toContain('mcp result');

  openaiResponseMessages = [{ content: 'quoted' }];
  await genTextByOpenaiDetailed(
    {
      question: '画像だけの引用です',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
    },
    [],
    { quoteId: 'image-only-quote' } as never,
    {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMcpToolRuntimeProvider: () => ({ createRuntime }),
    }
  );
  expect(createRuntime).toHaveBeenLastCalledWith({
    isMaster: false,
    hasThirdPartyContext: true,
  });
});
