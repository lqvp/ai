import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AffinityStore } from '../src/modules/aichat/affinity-store.js';
import {
  buildMemoryToolSpecs,
  executeMemoryToolCall,
  MEMORY_TOOL_SEARCH,
  type MemoryToolContext,
} from '../src/modules/aichat/memory/memory-tools.js';
import { AichatMemoryStore } from '../src/modules/aichat/memory/memory-store.js';
import type { MemoryEntry } from '../src/modules/aichat/memory/types.js';
import type { OpenaiToolCall } from '../src/modules/aichat/types.js';
import { buildOpenaiTools } from '../src/modules/aichat/tools.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ai-memory-tools-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function entry(overrides: Partial<MemoryEntry> = {}): MemoryEntry {
  const now = 1_800_000_000_000;
  return {
    id: overrides.id ?? `mem-${Math.random().toString(36).slice(2)}`,
    schemaVersion: 1,
    scope: 'user',
    userId: 'target-user',
    kind: 'fact',
    content: '対象ユーザーは紅茶が好き',
    memoryKey: 'fact:tea',
    tags: ['紅茶'],
    importance: 3,
    confidence: 0.7,
    firstSeenAt: now,
    lastConfirmedAt: now,
    createdAt: now,
    updatedAt: now,
    status: 'active',
    visibility: 'private',
    source: { extraction: 'conversation-extraction' },
    ...overrides,
  };
}

function call(name: string, args: Record<string, unknown>): OpenaiToolCall {
  return {
    id: 'call-memory',
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

async function memoryContext(
  entries: MemoryEntry[],
  options: { optedOut?: boolean } = {}
): Promise<MemoryToolContext> {
  const now = 1_800_000_000_000;
  const store = new AichatMemoryStore({
    filePath: join(tempDir(), 'memory.json'),
    now: () => now,
  });
  await store.upsertEntries(entries);
  if (options.optedOut) await store.setMemoryOptOut('target-user', true);
  return {
    store,
    now: () => now,
    resolveUser: async (reference) =>
      reference === '@target@example.com'
        ? { userId: 'target-user', acct: '@target@example.com' }
        : null,
  };
}

describe('memory_search tool', () => {
  it('is only added when a memory tool context is provided', () => {
    const withoutMemory = buildOpenaiTools(undefined, null);
    expect(withoutMemory.tools.map((tool) => tool.function.name)).not.toContain(
      MEMORY_TOOL_SEARCH
    );

    const ctx: MemoryToolContext = {
      store: new AichatMemoryStore({
        filePath: join(tempDir(), 'memory.json'),
      }),
      resolveUser: async () => null,
    };
    const withMemory = buildOpenaiTools(undefined, null, {
      memoryTools: ctx,
    });
    expect(withMemory.tools.map((tool) => tool.function.name)).toContain(
      MEMORY_TOOL_SEARCH
    );
    expect(buildMemoryToolSpecs()[0].function.parameters.required).toEqual([
      'user',
    ]);
  });

  it('returns only the resolved target user memories with privacy guidance', async () => {
    const ctx = await memoryContext([
      entry({
        id: 'target-private',
        content: '対象ユーザーは紅茶が好き',
        visibility: 'private',
      }),
      entry({
        id: 'target-public',
        content: '対象ユーザーは公開投稿でMisskey開発をしている',
        memoryKey: 'project:misskey',
        tags: ['misskey'],
        visibility: 'public',
      }),
      entry({
        id: 'other-user',
        userId: 'other-user',
        content: '別ユーザーは紅茶が好き',
        memoryKey: 'fact:other_tea',
      }),
    ]);

    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, {
        user: '@target@example.com',
        query: '普段の生活や人柄',
        limit: 5,
      }),
      ctx
    );

    expect(result).toContain('target_user: @target@example.com');
    expect(result).toContain('対象ユーザーは紅茶が好き');
    expect(result).toContain('対象ユーザーは公開投稿でMisskey開発をしている');
    expect(result).not.toContain('別ユーザーは紅茶が好き');
    expect(result).toContain('privacy_notice');
    expect(result).toContain('抽象化された助言');
    expect(result).toContain('非公開の具体的な事実そのもの');
  });

  it('does not expose memories after the target user opts out', async () => {
    const ctx = await memoryContext([entry()], { optedOut: true });
    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, { user: '@target@example.com' }),
      ctx
    );
    expect(result).toContain('保存・参照または藍チャット応答を停止しています');
    expect(result).not.toContain('対象ユーザーは紅茶が好き');
  });

  it('honors the combined engagement opt-out callback', async () => {
    const ctx = await memoryContext([entry()]);
    ctx.isUserOptedOut = async (userId) => userId === 'target-user';
    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, { user: '@target@example.com' }),
      ctx
    );
    expect(result).toContain('藍チャット応答を停止しています');
    expect(result).not.toContain('対象ユーザーは紅茶が好き');
  });

  it('treats について as filler in broad life-profile queries', async () => {
    const ctx = await memoryContext([
      entry({
        content: '対象ユーザーは紅茶が好き',
        memoryKey: 'fact:tea',
        tags: ['紅茶'],
      }),
    ]);
    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, {
        user: '@target@example.com',
        query: '最近の様子・悩み・活動について',
      }),
      ctx
    );
    expect(result).toContain('対象ユーザーは紅茶が好き');
  });

  it('keeps メモリ as a topic token for PC memory queries', async () => {
    const ctx = await memoryContext([
      entry({
        content: '対象ユーザーはメモリを32GBに交換した',
        memoryKey: 'event:memory_upgrade',
        tags: ['pc', 'メモリ'],
      }),
    ]);
    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, {
        user: '@target@example.com',
        query: 'メモリの増設',
      }),
      ctx
    );
    expect(result).toContain('対象ユーザーはメモリを32GBに交換した');
  });

  it('does not treat メモリから as a PC memory topic reference', async () => {
    const ctx = await memoryContext([
      entry({
        content: '対象ユーザーはメモリを32GBに交換した',
        memoryKey: 'event:memory_upgrade',
        tags: ['pc', 'メモリ'],
      }),
    ]);
    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, {
        user: '@target@example.com',
        query: 'メモリから就活の進捗',
      }),
      ctx
    );
    expect(result).toContain('memories: []');
    expect(result).not.toContain('対象ユーザーはメモリを32GBに交換した');
  });

  it('returns no memories for a specific query that does not match the target topic', async () => {
    const ctx = await memoryContext([
      entry({
        content: '対象ユーザーは紅茶が好き',
        memoryKey: 'fact:tea',
        tags: ['紅茶'],
      }),
    ]);
    const result = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, {
        user: '@target@example.com',
        query: '就活の進捗',
      }),
      ctx
    );
    expect(result).toContain('memories: []');
    expect(result).toContain('misskey_user_notes');
    expect(result).not.toContain('対象ユーザーは紅茶が好き');
  });

  it('guides the model toward public tools when memory is absent or unresolved', async () => {
    const ctx = await memoryContext([]);
    const empty = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, { user: '@target@example.com' }),
      ctx
    );
    expect(empty).toContain('memories: []');
    expect(empty).toContain('misskey_user_notes');

    const unresolved = await executeMemoryToolCall(
      call(MEMORY_TOOL_SEARCH, { user: '@unknown@example.com' }),
      ctx
    );
    expect(unresolved).toContain('解決できませんでした');
    expect(unresolved).toContain('misskey_search_users');
  });
});

describe('affinity user reference resolution', () => {
  it('resolves exact remote acct and direct user id without api access', async () => {
    const store = new AffinityStore({
      filePath: join(tempDir(), 'affinity.json'),
    });
    await store.applyInteractionUpdate({
      user: { id: 'target-user', username: 'target', host: 'example.com' },
      isMaster: false,
      delta: 1,
      note: null,
      userText: 'よろしくお願いします',
      source: 'chat',
    });

    await expect(
      store.resolveUserReference('@target@example.com')
    ).resolves.toEqual({
      userId: 'target-user',
      acct: '@target@example.com',
    });
    await expect(store.resolveUserReference('target-user')).resolves.toEqual({
      userId: 'target-user',
      acct: '@target@example.com',
    });
  });

  it('does not guess when a bare username matches multiple remote users', async () => {
    const store = new AffinityStore({
      filePath: join(tempDir(), 'affinity.json'),
    });
    for (const host of ['one.example', 'two.example']) {
      await store.applyInteractionUpdate({
        user: { id: `target-${host}`, username: 'target', host },
        isMaster: false,
        delta: 1,
        note: null,
        userText: 'よろしくお願いします',
        source: 'chat',
      });
    }

    await expect(store.resolveUserReference('@target')).resolves.toBeNull();
    await expect(
      store.resolveUserReference('@target@one.example')
    ).resolves.toEqual({
      userId: 'target-one.example',
      acct: '@target@one.example',
    });
  });
});
