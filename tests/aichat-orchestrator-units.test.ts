import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import loki from 'lokijs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type APIClient from '../src/api/APIClient.js';
import { initConfig } from '../src/config/index.js';
import { ContextRepository } from '../src/database/repositories.js';
import type Message from '../src/message.js';
import type { User } from '../src/misskey/types.js';
import { AffinityStore } from '../src/modules/aichat/affinity-store.js';
import { EmojiCatalog } from '../src/modules/aichat/emoji-catalog.js';
import {
  commandTextWithoutLeadingMentions,
  isChatEndCommand,
  normalizedCommandText,
} from '../src/modules/aichat/engagement.js';
import {
  type AiChatHist,
  ChatHistoryRepository,
} from '../src/modules/aichat/history-repository.js';
import {
  fetchQuotedNoteContext,
  findExistingHistoryInChain,
} from '../src/modules/aichat/note-context.js';
import { PromptTemplateLoader } from '../src/modules/aichat/prompt-templates.js';
import { SessionLifecycleManager } from '../src/modules/aichat/session-lifecycle.js';
import { Step2AuditCoordinator } from '../src/modules/aichat/step2-audit.js';
import { WanderStore } from '../src/modules/aichat/wander-store.js';
import { resolveTestConfig } from './test-config.js';

const dirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'ai-aichat-units-'));
  dirs.push(dir);
  return dir;
}

beforeEach(() => {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com',
      i: 'token',
      master: 'admin',
      gemini: { enabled: true, apiKey: 'g-key', chat: { enabled: true } },
    })
  );
});

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('note-context', () => {
  it('skips restricted quoted notes and returns historyItem for public quotes', async () => {
    const logs: string[] = [];
    const api = (async (_endpoint: string, param?: Record<string, unknown>) => {
      if (param?.noteId === 'followers-note') {
        return {
          id: 'followers-note',
          visibility: 'followers',
          text: 'secret',
        };
      }
      if (param?.noteId === 'public-note') {
        return {
          id: 'public-note',
          visibility: 'public',
          text: 'hello quote',
          files: [],
        };
      }
      throw new Error('not found');
    }) as unknown as APIClient['api'];

    const restricted = await fetchQuotedNoteContext(
      api,
      'followers-note',
      (m) => logs.push(m)
    );
    expect(restricted).toEqual({});
    expect(logs.some((m) => m.includes('限定公開'))).toBe(true);

    const pub = await fetchQuotedNoteContext(api, 'public-note', (m) =>
      logs.push(m)
    );
    expect(pub.historyItem?.content).toContain('hello quote');
    expect(pub.quotedFiles).toEqual([]);

    const missing = await fetchQuotedNoteContext(api, 'missing-note', (m) =>
      logs.push(m)
    );
    expect(missing).toEqual({});
    expect(logs.some((m) => m.includes('引用元ノートの取得に失敗'))).toBe(true);
  });

  it('preserves quoted text historyItem even if fetching quoted files fails', async () => {
    const logs: string[] = [];
    let calls = 0;
    const api = (async () => {
      calls++;
      if (calls === 1) {
        return { id: 'q-1', visibility: 'public', text: 'kept quote text' };
      }
      throw new Error('files fetch failed');
    }) as unknown as APIClient['api'];

    const res = await fetchQuotedNoteContext(api, 'q-1', (m) => logs.push(m));
    expect(res.historyItem?.content).toContain('kept quote text');
    expect(res.quotedFiles).toBeUndefined();
    expect(logs.some((m) => m.includes('files fetch failed'))).toBe(true);
  });

  it('finds existing history matching any note in chain', async () => {
    const db = new loki('note-context-chain');
    const history = new ChatHistoryRepository(
      db.addCollection<AiChatHist>('aichatHist', {
        indices: ['sessionId', 'postId', 'originalNoteId', 'chatUserId'],
      })
    );
    history.insert({
      sessionId: 's-1',
      postId: 'n-2',
      postIds: ['n-2'],
      createdAt: 1,
      type: 'openai',
      fromMention: true,
    });

    const api = (async () => [
      { id: 'n-1' },
      { id: 'n-2' },
    ]) as unknown as APIClient['api'];
    const found = await findExistingHistoryInChain(
      api,
      history,
      'n-3',
      'notes/conversation'
    );
    expect(found?.sessionId).toBe('s-1');
  });
});

describe('engagement command helpers', () => {
  it('normalizes whitespace/case and matches exact chat end commands only in chat mode', () => {
    const chatMsg = {
      text: '  AiChat 終了 ',
      extractedText: '  AiChat 終了 ',
      isChat: true,
    } as unknown as Message;
    const noteMsg = {
      text: 'aichat終了',
      extractedText: 'aichat終了',
      isChat: false,
    } as unknown as Message;

    expect(normalizedCommandText(chatMsg)).toBe('aichat終了');
    expect(isChatEndCommand(chatMsg)).toBe(true);
    expect(isChatEndCommand(noteMsg)).toBe(true);
  });

  it('ignores leading mentions when matching commands', () => {
    const msg = {
      text: '@me @bot aichat終了',
      extractedText: '@me aichat終了',
      isChat: false,
    } as unknown as Message;

    expect(commandTextWithoutLeadingMentions(msg)).toBe('aichat終了');
    expect(isChatEndCommand(msg)).toBe(true);
  });

  it('keeps @-prefixed invocation text in direct messages', () => {
    const msg = {
      text: '@aichat こんにちは',
      extractedText: '@aichat こんにちは',
      isChat: true,
    } as unknown as Message;

    expect(commandTextWithoutLeadingMentions(msg)).toBe('@aichat こんにちは');
  });

  it('does not treat leading account names containing aichat as invocation keywords', () => {
    const msg = {
      text: '@bot @aichat_fan お知らせです',
      extractedText: '@aichat_fan お知らせです',
      isChat: false,
    } as unknown as Message;

    expect(commandTextWithoutLeadingMentions(msg)).toBe('お知らせです');
    expect(commandTextWithoutLeadingMentions(msg)).not.toContain('aichat');
  });
});

describe('SessionLifecycleManager', () => {
  function createManager() {
    const dir = createTempDir();
    const db = new loki('session-lifecycle-unit');
    const history = new ChatHistoryRepository(
      db.addCollection<AiChatHist>('aichatHist', {
        indices: ['sessionId', 'postId', 'originalNoteId', 'chatUserId'],
      })
    );
    const contexts = new ContextRepository(
      db.addCollection('contexts', { indices: ['noteId', 'userId', 'module'] })
    );
    const wanderStore = new WanderStore({
      filePath: join(dir, 'wander.json'),
      log: () => {},
    });
    const unsubscribed: Array<string | null> = [];
    const manager = new SessionLifecycleManager({
      moduleName: 'aichat',
      history,
      contexts,
      wanderStore,
      unsubscribeReply: (key) => unsubscribed.push(key),
      log: () => {},
    });
    return { manager, history, contexts, unsubscribed };
  }

  it('serializes concurrent tasks per lock key and recovers after rejection', async () => {
    const { manager } = createManager();
    const events: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    const first = manager.runWithSessionLock('k1', async () => {
      events.push('first-start');
      await firstGate;
      events.push('first-end');
      throw new Error('boom');
    });
    const second = manager.runWithSessionLock('k1', async () => {
      events.push('second-run');
      return 'ok';
    });

    releaseFirst();
    await expect(first).rejects.toThrow('boom');
    expect(await second).toBe('ok');
    expect(events).toEqual(['first-start', 'first-end', 'second-run']);
  });

  it('guards duplicate in-flight note IDs and releases on completion', async () => {
    const { manager } = createManager();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = manager.runIfNotInFlight('note-1', 'dup', async () => {
      await gate;
      return 'ran';
    });
    const duplicate = await manager.runIfNotInFlight(
      'note-1',
      'dup',
      async () => 'should-not-run'
    );
    expect(duplicate).toBe('dup');

    release();
    expect(await first).toBe('ran');

    const after = await manager.runIfNotInFlight(
      'note-1',
      'dup',
      async () => 'ran-again'
    );
    expect(after).toBe('ran-again');
  });

  it('deduplicates unsubscribe calls when key and sessionId match', () => {
    const { manager, unsubscribed } = createManager();
    manager.unsubscribeSession({ sessionId: 's-1' }, 's-1');
    expect(unsubscribed).toEqual(['s-1']);

    manager.unsubscribeSession({ sessionId: 's-2' }, 'legacy-key');
    expect(unsubscribed).toEqual(['s-1', 'legacy-key', 's-2']);
  });
});

describe('Step2AuditCoordinator', () => {
  it('suppresses background reaction when tool already reacted and prunes expired IDs', async () => {
    const dir = createTempDir();
    const affinityStore = new AffinityStore({
      filePath: join(dir, 'affinity.json'),
      log: () => {},
    });
    const emojiCatalog = new EmojiCatalog({
      cacheFilePath: join(dir, 'emojis.json'),
      fetchEmojis: async () => [],
      log: () => {},
    });
    const promptTemplateLoader = new PromptTemplateLoader({
      directory: join(dir, 'prompts'),
      aiName: '藍',
      master: 'admin',
      log: () => {},
    });
    const react = vi.fn(async () => true);

    const coordinator = new Step2AuditCoordinator({
      affinityStore,
      emojiCatalog,
      promptTemplateLoader,
      lookupFriend: () => null,
      react,
      log: () => {},
    });

    const msg = {
      id: 'note-reacted',
      userId: 'u-1',
      user: { id: 'u-1', username: 'alice', host: null } as User,
      isChat: false,
      friend: null,
    } as unknown as Message;

    coordinator.markToolReacted('note-reacted', 1_000);
    // Empty text triggers deterministic path without hitting LLM
    const res = await coordinator.runBackgroundAudit(msg, '', false, 1, {
      react: true,
    });
    expect(res).toBeNull();
    expect(react).not.toHaveBeenCalled();

    // After TTL pruning, reaction is allowed again
    coordinator.pruneToolReactedNoteIds(1_000 + 3_600_001);
    const resAfterPrune = await coordinator.runBackgroundAudit(
      msg,
      '',
      false,
      2,
      { react: true }
    );
    expect(resAfterPrune).toBe('👀');
    expect(react).toHaveBeenCalledWith('note-reacted', '👀', null);
  });

  it('passes the last eight reaction applications to the palette, including repeats', async () => {
    const dir = createTempDir();
    const affinityStore = new AffinityStore({
      filePath: join(dir, 'affinity.json'),
      log: () => {},
    });
    const emojiCatalog = new EmojiCatalog({
      cacheFilePath: join(dir, 'emojis.json'),
      fetchEmojis: async () => [],
      log: () => {},
    });
    const paletteOptions: Array<{
      isRemoteNote?: boolean;
      recentEmojis?: readonly string[];
      maxCount?: number;
    }> = [];
    const selectPalette = vi.fn(
      async (
        _contextText: string,
        options: {
          isRemoteNote?: boolean;
          recentEmojis?: readonly string[];
          maxCount?: number;
        }
      ) => {
        paletteOptions.push({
          ...options,
          recentEmojis: [...(options.recentEmojis ?? [])],
        });
        return [];
      }
    );
    const applied = ['🍎', '🍌', '🍌', '🍇', '🍓', '🍑', '🥝', '🍍', '🥭'];
    const validateReaction = vi.fn(async () => applied.shift() ?? '👀');
    emojiCatalog.selectPalette =
      selectPalette as unknown as EmojiCatalog['selectPalette'];
    emojiCatalog.validateReaction =
      validateReaction as unknown as EmojiCatalog['validateReaction'];
    const promptTemplateLoader = new PromptTemplateLoader({
      directory: join(dir, 'prompts'),
      aiName: '藍',
      master: 'admin',
      log: () => {},
    });
    const coordinator = new Step2AuditCoordinator({
      affinityStore,
      emojiCatalog,
      promptTemplateLoader,
      lookupFriend: () => null,
      react: vi.fn(async () => true),
      log: () => {},
    });
    const msg = {
      id: 'note-recent-reaction',
      userId: 'u-1',
      user: { id: 'u-1', username: 'alice', host: null } as User,
      isChat: false,
      friend: null,
    } as unknown as Message;

    for (let turn = 1; turn <= 10; turn++) {
      await coordinator.runBackgroundAudit(msg, '', false, turn, {
        react: true,
      });
    }

    expect(selectPalette).toHaveBeenCalledTimes(10);
    expect(paletteOptions[9]).toMatchObject({
      recentEmojis: ['🍌', '🍌', '🍇', '🍓', '🍑', '🥝', '🍍', '🥭'],
    });
  });

  it('treats a final reaction inherited from presence as applied', async () => {
    const dir = createTempDir();
    const affinityStore = new AffinityStore({
      filePath: join(dir, 'affinity.json'),
      log: () => {},
    });
    const emojiCatalog = new EmojiCatalog({
      cacheFilePath: join(dir, 'emojis.json'),
      fetchEmojis: async () => [],
      log: () => {},
    });
    const promptTemplateLoader = new PromptTemplateLoader({
      directory: join(dir, 'prompts'),
      aiName: '藍',
      master: 'admin',
      log: () => {},
    });
    const react = vi.fn(async () => true);
    const replaceReaction = vi.fn(
      async (
        _noteId: string,
        nextEmoji: string | null,
        _createReaction: (emoji: string) => Promise<void>
      ) => (nextEmoji === '👀' ? 'already-present' : 'none')
    );
    const coordinator = new Step2AuditCoordinator({
      affinityStore,
      emojiCatalog,
      promptTemplateLoader,
      lookupFriend: () => null,
      react,
      replaceReaction,
      log: () => {},
    });
    const msg = {
      id: 'note-inherited-reaction',
      userId: 'u-1',
      user: { id: 'u-1', username: 'alice', host: null } as User,
      isChat: false,
      friend: null,
    } as unknown as Message;

    const result = await coordinator.runBackgroundAudit(msg, '', false, 1, {
      react: true,
    });

    expect(result).toBe('👀');
    expect(react).not.toHaveBeenCalled();
  });

  it('records react-only reactions so the next palette can avoid them', async () => {
    const dir = createTempDir();
    const affinityStore = new AffinityStore({
      filePath: join(dir, 'affinity.json'),
      log: () => {},
    });
    const emojiCatalog = new EmojiCatalog({
      cacheFilePath: join(dir, 'emojis.json'),
      fetchEmojis: async () => [],
      log: () => {},
    });
    const paletteOptions: Array<{
      isRemoteNote?: boolean;
      recentEmojis?: readonly string[];
      maxCount?: number;
    }> = [];
    const selectPalette = vi.fn(
      async (
        _contextText: string,
        options: {
          isRemoteNote?: boolean;
          recentEmojis?: readonly string[];
          maxCount?: number;
        }
      ) => {
        paletteOptions.push({
          ...options,
          recentEmojis: [...(options.recentEmojis ?? [])],
        });
        return [];
      }
    );
    emojiCatalog.selectPalette =
      selectPalette as unknown as EmojiCatalog['selectPalette'];
    const promptTemplateLoader = new PromptTemplateLoader({
      directory: join(dir, 'prompts'),
      aiName: '藍',
      master: 'admin',
      log: () => {},
    });
    const coordinator = new Step2AuditCoordinator({
      affinityStore,
      emojiCatalog,
      promptTemplateLoader,
      lookupFriend: () => null,
      react: vi.fn(async () => true),
      log: () => {},
    });
    const msg = {
      id: 'note-react-only',
      userId: 'u-1',
      user: { id: 'u-1', username: 'alice', host: null } as User,
      isChat: false,
      friend: null,
    } as unknown as Message;

    await coordinator.resolveReactOnlyReaction(msg, '', false, 1);
    await coordinator.resolveReactOnlyReaction(msg, '', false, 2);

    expect(selectPalette).toHaveBeenCalledTimes(2);
    expect(paletteOptions[1]).toMatchObject({
      recentEmojis: ['👀'],
    });
  });
});
