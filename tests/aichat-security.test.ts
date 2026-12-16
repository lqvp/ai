import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import loki from 'lokijs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type 藍 from '../src/ai.js';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';
import { ContextRepository } from '../src/database/repositories.js';
import type Message from '../src/message.js';
import type { User } from '../src/misskey/types.js';
import AiChatModule from '../src/modules/aichat/index.js';
import { AffinityStore } from '../src/modules/aichat/affinity-store.js';
import { auditInteraction } from '../src/modules/aichat/interaction-auditor.js';
import { AichatMemoryStore } from '../src/modules/aichat/memory/memory-store.js';
import { genTextByOpenaiDetailed } from '../src/modules/aichat/providers/openai.js';
import type { ProviderContext } from '../src/modules/aichat/providers/types.js';
import { RelationshipService } from '../src/services/relationship.js';
import { exaContents } from '../src/utils/exa.js';

let server: Server;
let baseUrl = '';
let nextOpenaiReply = '';
let openaiResponseMessages: Array<Record<string, unknown>> = [];
let lastOpenaiRequestBody: Record<string, unknown> | null = null;
let openaiRequestBodies: Array<Record<string, unknown>> = [];
const tempDirs: string[] = [];
let memoryDir = '';

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      try {
        lastOpenaiRequestBody = JSON.parse(
          Buffer.concat(chunks).toString('utf8')
        );
        if (lastOpenaiRequestBody) {
          openaiRequestBodies.push(lastOpenaiRequestBody);
        }
      } catch {
        lastOpenaiRequestBody = null;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const message = openaiResponseMessages.shift() ?? {
        content: nextOpenaiReply,
      };
      res.end(JSON.stringify({ choices: [{ message }] }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;

  memoryDir = mkdtempSync(join(tmpdir(), 'ai-aichat-security-'));
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      master: 'admin',
      masterUserId: 'master-uid',
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      exa: { enabled: true, apiKey: 'exa-key' },
    })
  );
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(memoryDir, { recursive: true, force: true });
});

describe('Security invariants', () => {
  it('enforces masterUserId precedence and rejects remote spoofing', () => {
    const rel = new RelationshipService(
      { api: async () => [] as never },
      'bot-id',
      'admin',
      'master-uid'
    );

    expect(
      rel.isMaster({ id: 'master-uid', username: 'renamed', host: null })
    ).toBe(true);
    expect(
      rel.isMaster({ id: 'other-uid', username: 'admin', host: null })
    ).toBe(false);
    expect(
      rel.isMaster({
        id: 'master-uid',
        username: 'admin',
        host: 'evil.example',
      })
    ).toBe(false);
  });

  it('strips disallowed content tool-call markup instead of leaking it to replies', async () => {
    let misskeyToolExecuted = false;
    nextOpenaiReply = 'functions.exa_read:1 {"url":"https://example.com"}';

    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMisskeyTools: () => ({
        api: async () => {
          misskeyToolExecuted = true;
          return [];
        },
        allowReaction: true,
      }),
    };

    const nonMasterMsg = {
      user: { id: 'u-guest', username: 'guest', host: null } as User,
    } as Message;

    const res = await genTextByOpenaiDetailed(
      {
        question: '検索して',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
      },
      [],
      nonMasterMsg,
      ctx
    );

    expect(misskeyToolExecuted).toBe(false);
    const toolNames = (
      (lastOpenaiRequestBody?.tools as Array<{
        function?: { name?: string };
      }>) ?? []
    ).map((tool) => tool.function?.name);
    // 読み取り系Misskeyツールは非マスターにも開放するが、リアクションと
    // 許可されていないWebツールは出さない
    expect(toolNames).toContain('misskey_search_notes');
    expect(toolNames).toContain('misskey_show_note');
    expect(toolNames).toContain('misskey_user_notes');
    expect(toolNames).not.toContain('misskey_create_reaction');
    expect(toolNames).not.toContain('exa_read');
    // 非許可ツールのマークアップは投稿本文へ漏らさず除去する
    expect(res).toEqual({
      text: '',
      metadataSuffix: '',
    });
  });

  it('exposes memory_search only to a verified master user id', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-memory-tool-security-'));
    tempDirs.push(dir);
    const memoryStore = new AichatMemoryStore({
      filePath: join(dir, 'memory.json'),
    });
    const memoryTools = {
      store: memoryStore,
      resolveUser: async () => null,
    };
    const makeCtx = (verified: boolean): ProviderContext => ({
      log: () => {},
      isMasterUser: () => true,
      isVerifiedMasterUserId: () => verified,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMemoryTools: () => memoryTools,
    });
    const masterMsg = {
      id: 'n-master',
      userId: 'master-uid',
      user: { id: 'master-uid', username: 'admin', host: null } as User,
      isChat: false,
    } as Message;
    const aiChat = {
      question: 'r_caの記憶を見て',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: false,
    };
    const toolNamesFromRequest = () =>
      (
        (lastOpenaiRequestBody?.tools as Array<{
          function?: { name?: string };
        }>) ?? []
      ).map((tool) => tool.function?.name);

    openaiResponseMessages = [{ content: '確認します' }];
    await genTextByOpenaiDetailed(aiChat, [], masterMsg, makeCtx(true));
    expect(toolNamesFromRequest()).toContain('memory_search');
    expect(JSON.stringify(lastOpenaiRequestBody?.messages)).toContain(
      'masterの最新の直接発言'
    );

    openaiResponseMessages = [{ content: '確認しません' }];
    await genTextByOpenaiDetailed(aiChat, [], masterMsg, makeCtx(false));
    expect(toolNamesFromRequest()).not.toContain('memory_search');

    openaiResponseMessages = [{ content: '公開情報だけで確認します' }];
    await genTextByOpenaiDetailed(
      { ...aiChat, question: 'r_caの公開投稿を見て' },
      [],
      masterMsg,
      makeCtx(true)
    );
    expect(toolNamesFromRequest()).not.toContain('memory_search');

    openaiResponseMessages = [{ content: '第三者文脈では確認しません' }];
    await genTextByOpenaiDetailed(
      aiChat,
      [],
      Object.assign({}, masterMsg, { quoteId: 'third-party-quote' }) as Message,
      makeCtx(true)
    );
    expect(toolNamesFromRequest()).not.toContain('memory_search');
  });

  it('executes memory_search as read-only and redacts memory contents from logs', async () => {
    const now = 1_800_000_000_000;
    const dir = mkdtempSync(join(tmpdir(), 'ai-memory-tool-loop-security-'));
    tempDirs.push(dir);
    const memoryStore = new AichatMemoryStore({
      filePath: join(dir, 'memory.json'),
      now: () => now,
    });
    const secretMemory = '対象ユーザーは個人的な持病の通院を控えている';
    await memoryStore.upsertEntries([
      {
        id: 'mem-target-private',
        schemaVersion: 1,
        scope: 'user',
        userId: 'target-user',
        kind: 'fact',
        content: secretMemory,
        memoryKey: 'fact:personal',
        tags: ['生活'],
        importance: 4,
        confidence: 0.8,
        firstSeenAt: now,
        lastConfirmedAt: now,
        createdAt: now,
        updatedAt: now,
        status: 'active',
        visibility: 'private',
        source: { extraction: 'conversation-extraction' },
      },
    ]);

    openaiRequestBodies = [];
    openaiResponseMessages = [
      {
        content: '',
        tool_calls: [
          {
            id: 'memory-call',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: '{"user":"@target@example.com","query":"普段の生活"}',
            },
          },
        ],
      },
      { content: '抽象化して励まします' },
    ];
    const logs: string[] = [];
    let writeToolStarted = false;
    const ctx: ProviderContext = {
      log: (message) => logs.push(message),
      isMasterUser: () => true,
      isVerifiedMasterUserId: () => true,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMemoryTools: () => ({
        store: memoryStore,
        resolveUser: async () => ({
          userId: 'target-user',
          acct: '@target@example.com',
        }),
      }),
    };
    const masterMsg = {
      id: 'n-master-memory',
      userId: 'master-uid',
      user: { id: 'master-uid', username: 'admin', host: null } as User,
      isChat: false,
    } as Message;

    const res = await genTextByOpenaiDetailed(
      {
        question: '@target@example.com の記憶から励まして',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
      },
      [],
      masterMsg,
      ctx,
      { onWriteToolStart: () => (writeToolStarted = true) }
    );

    expect(res).toEqual({
      text: '抽象化して励まします',
      metadataSuffix: '',
    });
    expect(writeToolStarted).toBe(false);
    expect(openaiRequestBodies).toHaveLength(2);
    const secondMessages = openaiRequestBodies[1].messages as Array<{
      role?: string;
      content?: unknown;
    }>;
    const toolMessage = secondMessages.find(
      (message) => message.role === 'tool'
    );
    expect(String(toolMessage?.content)).toContain(secretMemory);
    expect(logs.join('\n')).not.toContain(secretMemory);
    expect(logs.join('\n')).toContain('[memory search result redacted]');

    openaiResponseMessages = [
      {
        content: '',
        tool_calls: [
          {
            id: 'memory-call-leak',
            type: 'function',
            function: {
              name: 'memory_search',
              arguments: '{"user":"@target@example.com","query":"普段の生活"}',
            },
          },
        ],
      },
      { content: `ずばり言うと、${secretMemory}らしいです` },
    ];
    const leaked = await genTextByOpenaiDetailed(
      {
        question: '@target@example.com の記憶から励まして',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
      },
      [],
      masterMsg,
      ctx
    );
    if (!leaked || 'error' in leaked) {
      throw new Error('memory leak guard test did not return text');
    }
    expect(leaked.text).toContain('抽象化した助言に留めます');
    expect(leaked.text).not.toContain(secretMemory);
  });

  it('prefers the current Misskey user over stale affinity memory references', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-memory-tool-resolve-'));
    tempDirs.push(dir);
    initConfig(
      resolveTestConfig({
        host: baseUrl,
        i: 'token',
        master: 'admin',
        memoryDir: dir,
        aiProvider: {
          provider: 'openai',
          openai: { baseUrl, model: 'test-model' },
        },
        aichat: {
          enabled: true,
          followingOnly: false,
          wander: { enabled: false },
          affinity: { enabled: false },
        },
      })
    );

    const affinityPath = join(dir, 'aichat-affinity.json');
    const affinity = new AffinityStore({ filePath: affinityPath });
    for (const [username, userId] of [
      ['target', 'old-target-user'],
      ['missing', 'old-missing-user'],
    ]) {
      await affinity.applyInteractionUpdate({
        user: { id: userId, username, host: null },
        isMaster: false,
        delta: 1,
        note: null,
        userText: 'よろしくお願いします',
        source: 'chat',
      });
    }

    const db = new loki('memory-tool-resolve-test');
    const contexts = new ContextRepository(
      db.addCollection('contexts', { indices: ['noteId', 'userId', 'module'] })
    );
    const fakeAi = {
      account: { id: 'bot-id', username: 'ai', name: '藍' },
      log: () => {},
      repos: {
        contexts,
        moduleData: {
          ensure: () => ({ module: 'aichat', data: {} }),
          save: () => {},
        },
      },
      getCollection: <T extends object>(name: string) =>
        db.addCollection<T>(name),
      relationship: new RelationshipService(
        { api: async () => [] as never },
        'bot-id',
        'admin'
      ),
      reactions: { react: async () => true },
      lookupFriend: () => null,
      subscribeReply: () => {},
      unsubscribeReply: () => {},
      connection: {
        useSharedConnection: () => ({ on: () => {}, dispose: () => {} }),
      },
      api: async (endpoint: string, param?: Record<string, unknown>) => {
        if (endpoint === 'users/show' && param?.username === 'target') {
          return { id: 'current-target-user', username: 'target', host: null };
        }
        throw new Error('not found');
      },
    } as unknown as 藍;

    const mod = new AiChatModule();
    mod.init(fakeAi);
    mod.getHooks();
    const resolverOwner = mod as unknown as {
      resolveMemoryToolUser: (
        reference: string
      ) => Promise<{ userId: string; acct?: string } | null>;
    };

    await expect(
      resolverOwner.resolveMemoryToolUser.call(mod, '@target')
    ).resolves.toEqual({
      userId: 'current-target-user',
      acct: '@target',
    });
    await expect(
      resolverOwner.resolveMemoryToolUser.call(mod, '@missing')
    ).resolves.toEqual({
      userId: 'old-missing-user',
      acct: '@missing',
    });
    await mod.dispose();
  });

  it('deduplicates structured and content tool-call ids in tool result messages', async () => {
    openaiRequestBodies = [];
    openaiResponseMessages = [
      {
        content: 'functions.misskey_user_notes:0 {"userId":"u1"}',
        tool_calls: [
          {
            id: 'call_0',
            type: 'function',
            function: {
              name: 'misskey_show_note',
              arguments: '{"noteId":"n1"}',
            },
          },
        ],
      },
      { content: '完了です' },
    ];
    const endpoints: string[] = [];
    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMisskeyTools: () => ({
        api: async (endpoint: string) => {
          endpoints.push(endpoint);
          return endpoint === 'notes/show'
            ? { id: 'n1', text: 'note' }
            : [{ id: 'user-note-1', text: 'user posts' }];
        },
        allowReaction: false,
      }),
    };
    const nonMasterMsg = {
      user: { id: 'u-guest', username: 'guest', host: null } as User,
    } as Message;

    const res = await genTextByOpenaiDetailed(
      {
        question: '調べて',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
      },
      [],
      nonMasterMsg,
      ctx
    );

    expect(res).toEqual({ text: '完了です', metadataSuffix: '' });
    expect(endpoints.sort()).toEqual(['notes/show', 'users/notes']);
    expect(openaiRequestBodies).toHaveLength(2);
    const secondMessages = openaiRequestBodies[1].messages as Array<{
      role?: string;
      content?: unknown;
      tool_call_id?: string;
      tool_calls?: Array<{ id: string; function?: { name?: string } }>;
    }>;
    const assistantEntry = secondMessages.find(
      (message) => message.role === 'assistant' && message.tool_calls != null
    );
    const toolCalls = assistantEntry?.tool_calls ?? [];
    const callIds = toolCalls.map((call) => call.id);
    const toolMessages = secondMessages.filter(
      (message) => message.role === 'tool'
    );
    expect(new Set(callIds).size).toBe(2);
    expect(
      toolMessages.map((message) => message.tool_call_id ?? '').sort()
    ).toEqual([...callIds].sort());
    const nameById = new Map(
      toolCalls.map((call) => [call.id, call.function?.name])
    );
    for (const toolMessage of toolMessages) {
      const content = String(toolMessage.content);
      if (
        nameById.get(toolMessage.tool_call_id ?? '') === 'misskey_show_note'
      ) {
        expect(content).toContain('n1');
      } else {
        expect(content).toContain('user-note-1');
      }
    }
  });

  it('tells the final fallback response when the tool round limit is reached', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-openai-round-limit-'));
    tempDirs.push(dir);
    initConfig(
      resolveTestConfig({
        host: baseUrl,
        i: 'token',
        memoryDir: dir,
        aiProvider: {
          provider: 'openai',
          openai: { baseUrl, model: 'test-model' },
        },
        aichat: { tools: { maxRounds: 1 } },
      })
    );
    openaiRequestBodies = [];
    openaiResponseMessages = [
      {
        content: '',
        tool_calls: [
          {
            id: 'call_lookup',
            type: 'function',
            function: {
              name: 'misskey_show_note',
              arguments: '{"noteId":"n1"}',
            },
          },
        ],
      },
      { content: '途中までしか調べられませんでした' },
    ];
    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMisskeyTools: () => ({
        api: async () => ({ id: 'n1', text: 'note' }),
        allowReaction: false,
      }),
    };
    const nonMasterMsg = {
      user: { id: 'u-guest', username: 'guest', host: null } as User,
    } as Message;

    const res = await genTextByOpenaiDetailed(
      {
        question: '調べて',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: false,
      },
      [],
      nonMasterMsg,
      ctx
    );

    expect(res).toEqual({
      text: '途中までしか調べられませんでした',
      metadataSuffix: '',
    });
    expect(openaiRequestBodies).toHaveLength(2);
    const finalRequest = openaiRequestBodies[1];
    expect(finalRequest.tool_choice).toBe('none');
    expect(JSON.stringify(finalRequest.messages)).toContain(
      'ツール呼び出しの上限に達したため'
    );
    expect(JSON.stringify(finalRequest.messages)).toContain('途中結果');
  });

  it('keeps explanatory text that mentions tool_calls without JSON markup', async () => {
    nextOpenaiReply = 'OpenAIでは "tool_calls": [] の形式で返ります';

    const res = await genTextByOpenaiDetailed(
      {
        question: 'tool_callsについて教えて',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: false,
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
      text: 'OpenAIでは "tool_calls": [] の形式で返ります',
      metadataSuffix: '',
    });
  });

  it('does not expose Misskey tools to non-interactive automatic posts', async () => {
    nextOpenaiReply = '自動投稿です';
    let misskeyToolsRequested = false;
    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMisskeyTools: () => {
        misskeyToolsRequested = true;
        return { api: async () => [], allowReaction: true };
      },
    };

    await genTextByOpenaiDetailed(
      {
        question: '作文して',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: false,
      },
      [],
      undefined,
      ctx
    );

    expect(misskeyToolsRequested).toBe(false);
    expect(lastOpenaiRequestBody?.tools).toBeUndefined();
  });

  it('omits the reaction tool when third-party reply-chain context is present', async () => {
    nextOpenaiReply = '了解です';
    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => true,
      isVerifiedMasterUserId: () => true,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '\n返信チェーンの投稿: 第三者の投稿',
      getMisskeyTools: () => ({
        api: async () => [],
        allowReaction: true,
      }),
    };
    const masterMsg = {
      user: { id: 'master-uid', username: 'admin', host: null } as User,
    } as Message;
    const baseChat = {
      question: '返信して',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
    };

    await genTextByOpenaiDetailed(baseChat, [], masterMsg, ctx);
    let toolNames = (
      (lastOpenaiRequestBody?.tools as Array<{
        function?: { name?: string };
      }>) ?? []
    ).map((tool) => tool.function?.name);
    expect(toolNames).toContain('misskey_create_reaction');

    await genTextByOpenaiDetailed(
      {
        ...baseChat,
        timelineContext: { replyChain: [{ text: '第三者の投稿' }] },
      },
      [],
      masterMsg,
      ctx
    );
    toolNames = (
      (lastOpenaiRequestBody?.tools as Array<{
        function?: { name?: string };
      }>) ?? []
    ).map((tool) => tool.function?.name);
    expect(toolNames).toContain('misskey_show_note');
    expect(toolNames).not.toContain('misskey_create_reaction');
  });

  it('treats branch history written by another user as third-party context', async () => {
    nextOpenaiReply = '了解です';
    const seenThirdPartyContext: Array<boolean | undefined> = [];
    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => true,
      isVerifiedMasterUserId: () => true,
      botUserId: 'bot-id',
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getModuleCapabilityRuntime: (_msg, options) => {
        seenThirdPartyContext.push(options?.hasThirdPartyContext);
        return null;
      },
    };
    const masterMsg = {
      userId: 'master-uid',
      user: { id: 'master-uid', username: 'admin', host: null } as User,
      isChat: false,
    } as Message;
    const baseChat = {
      question: 'このノートにリアクションして',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
    };

    await genTextByOpenaiDetailed(
      {
        ...baseChat,
        history: [
          {
            role: 'user',
            content: '別ユーザーの発言',
            speakerUserId: 'other-user',
          },
        ],
      },
      [],
      masterMsg,
      ctx
    );
    expect(seenThirdPartyContext.at(-1)).toBe(true);

    await genTextByOpenaiDetailed(
      {
        ...baseChat,
        history: [
          {
            role: 'user',
            content: 'masterの発言',
            speakerUserId: 'master-uid',
          },
        ],
      },
      [],
      masterMsg,
      ctx
    );
    expect(seenThirdPartyContext.at(-1)).toBe(false);
  });

  it('omits the legacy reaction tool without verified master user ID', async () => {
    nextOpenaiReply = '了解です';
    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => true,
      isVerifiedMasterUserId: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMisskeyTools: () => ({
        api: async () => [],
        allowReaction: true,
      }),
    };
    const masterMsg = {
      user: { id: 'master-uid', username: 'admin', host: null } as User,
    } as Message;

    await genTextByOpenaiDetailed(
      {
        question: 'リアクションして',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
      },
      [],
      masterMsg,
      ctx
    );

    const toolNames = (
      (lastOpenaiRequestBody?.tools as Array<{
        function?: { name?: string };
      }>) ?? []
    ).map((tool) => tool.function?.name);
    expect(toolNames).toContain('misskey_show_note');
    expect(toolNames).not.toContain('misskey_create_reaction');
  });

  it('does not parse tool-call markup hidden inside thinking blocks', async () => {
    openaiRequestBodies = [];
    nextOpenaiReply =
      '<think>functions.exa_read:0 {"url":"https://example.com"}</think>普通の返答です';

    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => true,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
      getMisskeyTools: () => ({
        api: async () => [],
        allowReaction: true,
      }),
    };

    const masterMsg = {
      user: { id: 'master-uid', username: 'admin', host: null } as User,
    } as Message;

    const res = await genTextByOpenaiDetailed(
      {
        question: 'URLを読んで',
        prompt: 'sys',
        api: baseUrl,
        key: '',
        fromMention: true,
        allowWebTools: true,
      },
      [],
      masterMsg,
      ctx
    );

    expect(res).toEqual({ text: '普通の返答です', metadataSuffix: '' });
    expect(openaiRequestBodies).toHaveLength(1);
    expect(JSON.stringify(openaiRequestBodies[0].messages)).not.toContain(
      '"role":"tool"'
    );
  });

  it('enforces the LLM daily budget for each OpenAI API request round', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-openai-budget-'));
    tempDirs.push(dir);
    initConfig(
      resolveTestConfig({
        host: baseUrl,
        i: 'token',
        memoryDir: dir,
        aiProvider: {
          provider: 'openai',
          openai: { baseUrl, model: 'test-model' },
        },
        aichat: { llmBudget: { maxCallsPerDay: 1 } },
      })
    );
    openaiRequestBodies = [];
    nextOpenaiReply = '';

    const ctx: ProviderContext = {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
    };

    await expect(
      genTextByOpenaiDetailed(
        {
          question: '返答して',
          prompt: 'sys',
          api: baseUrl,
          key: '',
          fromMention: true,
          allowWebTools: false,
        },
        [],
        undefined,
        ctx
      )
    ).rejects.toMatchObject({ name: 'LlmBudgetBlockedError' });
    // 1回目で空応答でも、最終応答の再取得は残り予算0なので送信しない
    expect(openaiRequestBodies).toHaveLength(1);
  });

  it('blocks private/loopback/metadata URLs in exaContents', async () => {
    expect(await exaContents('http://127.0.0.1:8080/secret')).toContain(
      'private or local URLs are not allowed'
    );
    expect(
      await exaContents('http://169.254.169.254/latest/meta-data/')
    ).toContain('private or local URLs are not allowed');
    expect(await exaContents('http://localhost:3000/')).toContain(
      'private or local URLs are not allowed'
    );
  });

  it('skips restricted quoteId notes before fetchNoteFiles or prompt leakage', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-aichat-quote-sec-'));
    tempDirs.push(dir);
    initConfig(
      resolveTestConfig({
        host: baseUrl,
        i: 'token',
        master: 'admin',
        memoryDir: dir,
        aiProvider: {
          provider: 'openai',
          openai: { baseUrl, model: 'test-model' },
        },
        aichat: {
          enabled: true,
          followingOnly: false,
          wander: { enabled: false },
          affinity: { enabled: false },
        },
      })
    );

    const db = new loki('sec-quote-test');
    const contexts = new ContextRepository(
      db.addCollection('contexts', { indices: ['noteId', 'userId', 'module'] })
    );
    const notesShowCalls: string[] = [];

    const fakeAi = {
      account: { id: 'bot-id', username: 'ai', name: '藍' },
      log: () => {},
      repos: {
        contexts,
        moduleData: {
          ensure: () => ({ module: 'aichat', data: {} }),
          save: () => {},
        },
      },
      getCollection: <T extends object>(name: string) =>
        db.addCollection<T>(name),
      relationship: new RelationshipService(
        { api: async () => [] as never },
        'bot-id',
        'admin'
      ),
      reactions: { react: async () => true },
      lookupFriend: () => null,
      subscribeReply: () => {},
      unsubscribeReply: () => {},
      connection: {
        useSharedConnection: () => ({ on: () => {}, dispose: () => {} }),
      },
      api: async (endpoint: string, param?: Record<string, unknown>) => {
        if (endpoint === 'notes/show') {
          notesShowCalls.push(String(param?.noteId));
          if (param?.noteId === 'secret-quote') {
            return {
              id: 'secret-quote',
              visibility: 'followers',
              text: 'TOP_SECRET_FOLLOWERS_NOTE',
              files: [
                { type: 'image/png', url: 'https://example.com/secret.png' },
              ],
            };
          }
          return { id: param?.noteId, files: [] };
        }
        return [];
      },
    } as unknown as 藍;

    nextOpenaiReply = 'こんにちは！';
    const mod = new AiChatModule();
    mod.init(fakeAi);
    const hooks = mod.getHooks();

    const msg = {
      id: 'mention-1',
      userId: 'u-guest',
      user: { id: 'u-guest', username: 'guest', host: null } as User,
      text: '@ai aichat これ読んで',
      extractedText: 'aichat これ読んで',
      quoteId: 'secret-quote',
      isChat: false,
      friend: null,
      includes: (words: string[]) => words.some((w) => w === 'aichat'),
      reply: async () => ({ id: 'reply-1' }),
    } as unknown as Message;

    await hooks.mentionHook!(msg);
    mod.dispose();

    // notes/show は引用元確認で1回、添付ファイル取得で1回(mention-1)のみ呼ばれ、secret-quote のファイル取得は呼ばれない
    expect(notesShowCalls).toEqual(['secret-quote', 'mention-1']);
    const messagesJson = JSON.stringify(lastOpenaiRequestBody?.messages ?? []);
    expect(messagesJson).not.toContain('TOP_SECRET_FOLLOWERS_NOTE');
  });

  it('audits only userText without bot_reply and disables note updates under 8 chars', async () => {
    let capturedUserPayload = '';
    const shortRes = await auditInteraction({
      userText: 'おはよう',
      currentNote: '既存メモ',
      currentScore: 10,
      isMaster: false,
      emojiPalette: [':ohayo:'],
      allowNoteUpdate: true,
      allowReaction: true,
      callLlm: async (_sys, usr) => {
        capturedUserPayload = usr;
        return { reaction: ':ohayo:', delta: 1, note: '上書きしたい' };
      },
    });

    expect(JSON.parse(capturedUserPayload).allow_note_update).toBe(false);
    expect(shortRes.note).toBeNull();
    expect(shortRes.reaction).toBe(':ohayo:');

    const imageOnly = await auditInteraction({
      userText: '',
      currentNote: '既存メモ',
      currentScore: 10,
      isMaster: false,
      emojiPalette: [],
      allowNoteUpdate: true,
      allowReaction: true,
    });
    expect(imageOnly).toEqual({ reaction: '👀', delta: 0, note: null });
  });

  it('uses a warm Unicode fallback when the audit LLM call fails', async () => {
    const res = await auditInteraction({
      userText: '家事やれ',
      currentNote: '',
      currentScore: 50,
      isMaster: true,
      emojiPalette: [':okdesu:'],
      allowNoteUpdate: false,
      allowReaction: true,
      callLlm: async () => null,
    });

    expect(res).toEqual({ reaction: '❤️', delta: 0, note: null });
  });
});
