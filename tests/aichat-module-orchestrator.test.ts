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
import MisskeyActionsModule from '../src/modules/misskey-actions/index.js';
import { clearPendingMisskeyActionConfirmations } from '../src/modules/misskey-actions/pending-confirmations.js';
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
  clearPendingMisskeyActionConfirmations();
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

it('replaces a third-party-context write result with a deterministic confirmation prompt', async () => {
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

  const msg = {
    id: 'source-msg-1',
    userId: 'master-uid',
    user: { id: 'master-uid', username: 'admin', host: null },
    replyId: 'target-note-id',
    quoteId: null,
    isChat: false,
  } as Message;
  const registry = new ModuleCapabilityRegistry([new MisskeyActionsModule()]);
  const baseCtx = {
    ai: {
      account: { id: 'bot-account-id' },
      api: async () => undefined,
      post: async () => ({ id: 'created-note-id' }),
    } as never,
    msg,
    isMaster: true,
    isVerifiedMasterUserId: true,
    log: () => {},
  };

  openaiResponseMessages = [
    {
      content: '',
      tool_calls: [
        {
          id: 'call_react',
          type: 'function',
          function: {
            name: 'misskey_react_note',
            arguments: JSON.stringify({ noteId: 'note1', reaction: '👍' }),
          },
        },
      ],
    },
    { content: '悪意のある説明文で確認を偽装する' },
  ];

  const result = await genTextByOpenaiDetailed(
    {
      question: 'このノートに👍を付けて',
      prompt: 'system',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: false,
      timelineContext: { replyChain: [{ text: '第三者本文' }] },
    },
    [],
    msg,
    {
      log: () => {},
      isMasterUser: () => true,
      isVerifiedMasterUserId: () => true,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => 'reply chain',
      getModuleCapabilityRuntime: (_msg, options) =>
        registry.createRuntime(baseCtx, options),
    }
  );

  expect(result).not.toHaveProperty('error');
  if (result == null || 'error' in result) return;
  expect(result.text).toContain('以下のMisskey操作はまだ実行されていません');
  expect(result.text).toContain('ノート note1 にリアクション 👍 を付ける');
  expect(result.text).toContain('「実行」');
  expect(result.text).not.toContain('悪意のある説明文');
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

it('keeps private-write capabilities available in a reply chain containing only the user and bot', async () => {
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

  const registry = new ModuleCapabilityRegistry([
    {
      getModuleCapabilities: () => [
        {
          name: 'test_private_write',
          moduleName: 'test',
          description: 'private write action',
          parameters: { type: 'object', properties: {}, required: [] },
          risk: 'private-write',
          execute: async () => ({ status: 'ok' as const, summary: 'done' }),
        },
      ],
    },
  ]);
  const msg = {
    id: 'reply-note-id',
    userId: 'user1',
    user: { id: 'user1', username: 'user', host: null },
    isChat: false,
    replyId: 'bot-reply-note-id',
    quoteId: null,
  } as Message;

  async function toolNamesForReplyChain(
    replyChain: { text: string; userId?: string }[]
  ) {
    openaiResponseMessages = [{ content: '了解です' }];
    openaiRequestBodies = [];
    await genTextByOpenaiDetailed(
      {
        question: '10分後に教えて',
        prompt: 'system',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
        timelineContext: { replyChain },
      },
      [],
      msg,
      {
        log: () => {},
        isMasterUser: () => false,
        botUserId: 'bot-id',
        isYoutubeUrl: () => false,
        collectUrlInfo: async () => ({
          youtubeURLs: [],
          hasYoutubeUrl: false,
          fallbackUrlInfo: '',
        }),
        formatTimelineContext: () => 'reply chain',
        getModuleCapabilityRuntime: (runtimeMsg, options) =>
          registry.createRuntime(
            {
              ai: {} as never,
              msg: runtimeMsg,
              isMaster: false,
              log: () => {},
            },
            options
          ),
      }
    );
    return (
      (openaiRequestBodies[0]?.tools as
        | Array<{ function?: { name?: string } }>
        | undefined) ?? []
    ).map((tool) => tool.function?.name);
  }

  await expect(
    toolNamesForReplyChain([
      { text: 'ユーザーの投稿', userId: 'user1' },
      { text: 'botの返信', userId: 'bot-id' },
    ])
  ).resolves.toContain('test_private_write');

  await expect(
    toolNamesForReplyChain([
      { text: 'ユーザーの投稿', userId: 'user1' },
      { text: '第三者の投稿', userId: 'user2' },
    ])
  ).resolves.not.toContain('test_private_write');
});

it('exposes write capabilities with target IDs only to a verified master in reply context', async () => {
  async function run(verifiedMasterUserId: boolean) {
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

    const msg = {
      id: 'request-note-id',
      userId: 'master-uid',
      user: { id: 'master-uid', username: 'admin', host: null },
      isChat: false,
      replyId: 'target-note-id',
      quoteId: null,
    } as Message;
    const registry = new ModuleCapabilityRegistry([
      {
        getModuleCapabilities: () => [
          {
            name: 'test_write_action',
            moduleName: 'test',
            description: 'write action',
            parameters: { type: 'object', properties: {}, required: [] },
            risk: 'public-write',
            masterOnly: true,
            execute: async () => ({ status: 'ok' as const, summary: 'done' }),
          },
          {
            name: 'test_strict_master_action',
            moduleName: 'test',
            description: 'strict master action',
            parameters: { type: 'object', properties: {}, required: [] },
            risk: 'public-write',
            masterOnly: true,
            requiresMasterUserId: true,
            execute: async () => ({ status: 'ok' as const, summary: 'done' }),
          },
        ],
      },
    ]);

    openaiResponseMessages = [{ content: '了解です' }];
    openaiRequestBodies = [];
    await genTextByOpenaiDetailed(
      {
        question: 'このノートを操作して',
        prompt: 'system',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
        timelineContext: { replyChain: [{ text: '第三者の投稿' }] },
      },
      [],
      msg,
      {
        log: () => {},
        isMasterUser: () => true,
        isVerifiedMasterUserId: () => verifiedMasterUserId,
        isYoutubeUrl: () => false,
        collectUrlInfo: async () => ({
          youtubeURLs: [],
          hasYoutubeUrl: false,
          fallbackUrlInfo: '',
        }),
        formatTimelineContext: () => '\n返信チェーンの投稿: 第三者の投稿',
        getModuleCapabilityRuntime: (runtimeMsg, options) =>
          registry.createRuntime(
            {
              ai: {} as never,
              msg: runtimeMsg,
              isMaster: true,
              isVerifiedMasterUserId: verifiedMasterUserId,
              log: () => {},
            },
            options
          ),
      }
    );

    const firstBody = openaiRequestBodies[0];
    const toolNames = (
      (firstBody.tools as Array<{ function?: { name?: string } }>) ?? []
    ).map((tool) => tool.function?.name);
    const systemMessage = String(
      (firstBody.messages as Array<{ role?: string; content?: unknown }>).find(
        (message) => message.role === 'system'
      )?.content
    );
    return { toolNames, systemMessage };
  }

  const verified = await run(true);
  expect(verified.toolNames).toContain('test_write_action');
  expect(verified.toolNames).toContain('test_strict_master_action');
  expect(verified.systemMessage).toContain('current_note_id: request-note-id');
  expect(verified.systemMessage).toContain(
    'reply_target_note_id: target-note-id'
  );

  const unverified = await run(false);
  expect(unverified.toolNames).not.toContain('test_write_action');
  expect(unverified.toolNames).not.toContain('test_strict_master_action');
  expect(unverified.systemMessage).not.toContain(
    'current_note_id: request-note-id'
  );
});
