import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { ModuleCapabilityRegistry } from '../src/capabilities/runtime.js';
import { initConfig } from '../src/config/index.js';
import type Message from '../src/message.js';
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
      const message = openaiResponseMessages.shift() ?? {};
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  memoryDir = mkdtempSync(join(tmpdir(), 'ai-module-orchestrator-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(memoryDir, { recursive: true, force: true });
});

beforeEach(() => {
  openaiResponseMessages = [];
  openaiRequestBodies = [];
});

it('executes a module capability through the OpenAI tool loop and returns attachments', async () => {
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
    })
  );

  const msg = { userId: 'user1' } as Message;
  const registry = new ModuleCapabilityRegistry([
    {
      getModuleCapabilities: () => [
        {
          name: 'test_generate_file',
          moduleName: 'test',
          description: 'generate a test file',
          parameters: { type: 'object', properties: {}, required: [] },
          risk: 'read',
          execute: async () => ({
            status: 'ok' as const,
            summary: 'test file generated',
            artifacts: [{ id: 'drive-file-1', filename: 'test.png' }],
            attributions: [
              'Weather data by Open-Meteo.com https://open-meteo.com/ / CC-BY 4.0 https://creativecommons.org/licenses/by/4.0/',
            ],
          }),
        },
      ],
    },
  ]);
  const runtime = registry.createRuntime({
    ai: {} as never,
    msg,
    isMaster: false,
    log: () => {},
  });

  openaiResponseMessages = [
    {
      content: '',
      tool_calls: [
        {
          id: 'call_generate',
          type: 'function',
          function: { name: 'test_generate_file', arguments: '{}' },
        },
      ],
    },
    { content: 'ファイルを作成しました' },
  ];

  const result = await genTextByOpenaiDetailed(
    {
      question: 'ファイルを作って',
      prompt: 'system',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: false,
    },
    [],
    msg,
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
      getModuleCapabilityRuntime: () => runtime,
    }
  );

  expect(result).toMatchObject({
    text: 'ファイルを作成しました',
    metadataSuffix:
      'Weather data by Open-Meteo.com https://open-meteo.com/ / CC-BY 4.0 https://creativecommons.org/licenses/by/4.0/',
    attachments: [{ id: 'drive-file-1', filename: 'test.png' }],
  });
  expect(openaiRequestBodies).toHaveLength(2);

  const firstTools = openaiRequestBodies[0].tools as Array<{
    function?: { name?: string };
  }>;
  expect(firstTools.map((tool) => tool.function?.name)).toContain(
    'test_generate_file'
  );

  const secondMessages = openaiRequestBodies[1].messages as Array<{
    role?: string;
    content?: unknown;
  }>;
  const toolMessage = secondMessages.find((message) => message.role === 'tool');
  expect(String(toolMessage?.content)).toContain('test file generated');
  expect(String(toolMessage?.content)).toContain('drive-file-1');

  const systemMessage = String(
    (
      openaiRequestBodies[0].messages as Array<{
        role?: string;
        content?: unknown;
      }>
    ).find((message) => message.role === 'system')?.content
  );
  expect(systemMessage).toContain('モジュール実行ツール利用指針');
});

it('keeps generated artifacts when the budget stops a later tool round', async () => {
  const budgetDir = mkdtempSync(join(memoryDir, 'budget-'));
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir: budgetDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      aichat: { llmBudget: { maxCallsPerDay: 2 } },
    })
  );

  const msg = { userId: 'user1' } as Message;
  const runtime = new ModuleCapabilityRegistry([
    {
      getModuleCapabilities: () => [
        {
          name: 'test_generate_file',
          moduleName: 'test',
          description: 'generate a test file',
          parameters: { type: 'object', properties: {}, required: [] },
          risk: 'read',
          execute: async () => ({
            status: 'ok' as const,
            summary: 'test file generated',
            artifacts: [{ id: 'drive-file-1', filename: 'test.png' }],
          }),
        },
      ],
    },
  ]).createRuntime({
    ai: {} as never,
    msg,
    isMaster: false,
    log: () => {},
  });

  openaiResponseMessages = [
    {
      content: '',
      tool_calls: [
        {
          id: 'call_generate',
          type: 'function',
          function: { name: 'test_generate_file', arguments: '{}' },
        },
      ],
    },
    {
      content: '',
      tool_calls: [
        {
          id: 'call_generate_again',
          type: 'function',
          function: { name: 'test_generate_file', arguments: '{}' },
        },
      ],
    },
  ];

  const result = await genTextByOpenaiDetailed(
    {
      question: 'ファイルを作って',
      prompt: 'system',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: false,
    },
    [],
    msg,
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
      getModuleCapabilityRuntime: () => runtime,
    }
  );

  expect(result).toMatchObject({
    text: 'LLM予算上限のため、追加のツール操作は実行せず、結果の要約も生成できませんでした。',
    metadataSuffix: '',
    attachments: [{ id: 'drive-file-1', filename: 'test.png' }],
  });
  expect(openaiRequestBodies).toHaveLength(2);
});
