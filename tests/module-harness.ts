import loki from 'lokijs';
import { type Mock, vi } from 'vitest';
import type 藍 from '../src/ai.js';
import Friend, { type FriendDoc } from '../src/friend.js';
import type Message from '../src/message.js';
import type Module from '../src/module.js';
import includes from '../src/utils/includes.js';
import or from '../src/utils/or.js';

/**
 * 小さなモジュールを単体で動かすための藍の最小フェイク。
 * Misskey API・投稿・タイマー永続化は spy、コレクションはメモリ上の LokiJS を使う。
 */
export type FakeAi = {
  account: { id: string; username: string };
  lastSleepedAt: number;
  log: Mock<(msg: string) => void>;
  post: Mock<(param: Record<string, unknown>) => Promise<{ id: string }>>;
  sendMessage: Mock<
    (userId: string, param: Record<string, unknown>) => Promise<undefined>
  >;
  api: Mock<
    (endpoint: string, param?: Record<string, unknown>) => Promise<unknown>
  >;
  subscribeReply: Mock<(...args: unknown[]) => void>;
  unsubscribeReply: Mock<(...args: unknown[]) => void>;
  setTimeoutWithPersistence: Mock<(...args: unknown[]) => void>;
  getCollection: (
    name: string,
    opts?: { indices?: string[] }
  ) => loki.Collection<any>;
  lookupFriend: (userId: string) => Friend | null;
  repos: {
    moduleData: {
      ensure: (module: string) => { module: string; data: object };
      save: Mock<(doc: unknown) => void>;
    };
    friends: {
      save: Mock<(doc: FriendDoc) => void>;
      findById: (userId: string) => FriendDoc | null;
      findBornOn: Mock<(monthDay: string) => FriendDoc[]>;
      upsert: (user: FriendDoc['user']) => FriendDoc;
    };
  };
};

export type FakeAiHarness = {
  ai: FakeAi;
  asAi: 藍;
  db: loki;
  friends: Map<string, FriendDoc>;
};

export function createFakeAi(friendDocs: FriendDoc[] = []): FakeAiHarness {
  const db = new loki('module-harness.json');
  const friends = new Map(friendDocs.map((doc) => [doc.userId, doc]));
  let postCount = 0;

  const ai: FakeAi = {
    account: { id: 'bot-id', username: 'ai' },
    lastSleepedAt: Date.now(),
    log: vi.fn(),
    post: vi.fn(async () => ({ id: `posted-${++postCount}` })),
    sendMessage: vi.fn(async () => undefined),
    api: vi.fn(async () => ({}) as unknown),
    subscribeReply: vi.fn(),
    unsubscribeReply: vi.fn(),
    setTimeoutWithPersistence: vi.fn(),
    getCollection: (name: string, opts?: { indices?: string[] }) =>
      db.getCollection(name) ?? db.addCollection(name, opts as never),
    lookupFriend: (userId: string): Friend | null => {
      const doc = friends.get(userId);
      return doc ? new Friend(ai as unknown as 藍, { doc }) : null;
    },
    repos: {
      moduleData: {
        ensure: (module: string) => ({ module, data: {} }),
        save: vi.fn(),
      },
      friends: {
        save: vi.fn(),
        findById: (userId: string) => friends.get(userId) ?? null,
        findBornOn: vi.fn((monthDay: string) =>
          [...friends.values()].filter((doc) =>
            doc.user.birthday?.endsWith(monthDay)
          )
        ),
        upsert: (user: FriendDoc['user']) => {
          const existing = friends.get(user.id);
          if (existing) return existing;
          const doc: FriendDoc = { userId: user.id, user };
          friends.set(user.id, doc);
          return doc;
        },
      },
    },
  };

  return { ai, asAi: ai as unknown as 藍, db, friends };
}

export function makeFriendDoc(
  userId: string,
  overrides: Partial<FriendDoc> = {}
): FriendDoc {
  return {
    userId,
    user: { id: userId, username: userId, host: null },
    ...overrides,
  };
}

export type FakeMessageOptions = {
  text: string | null;
  id?: string;
  userId?: string;
  username?: string;
  host?: string | null;
  isChat?: boolean;
  quoteId?: string | null;
  visibility?: string;
  visibleUserIds?: string[];
  friendDoc?: FriendDoc;
};

/**
 * Message の公開面だけを持つフェイク。includes/or は本物のユーティリティで判定する。
 */
export function createFakeMessage(
  ai: FakeAi,
  {
    text,
    id = 'note-1',
    userId = 'user-1',
    username = userId,
    host = null,
    isChat = false,
    quoteId = null,
    visibility = isChat ? undefined : 'public',
    visibleUserIds,
    friendDoc,
  }: FakeMessageOptions
) {
  const doc =
    friendDoc ??
    ai.repos.friends.upsert({ id: userId, username, host }) ??
    makeFriendDoc(userId);
  const reply = vi.fn(
    async (_text: string | null, _opts?: Record<string, unknown>) => ({
      id: 'reply-1',
    })
  );
  const message = {
    id,
    userId,
    user: { id: userId, username, host },
    text,
    extractedText: text?.trim() ?? '',
    isChat,
    quoteId,
    visibility,
    visibleUserIds,
    friend: new Friend(ai as unknown as 藍, { doc }),
    includes: (words: string[]) =>
      text == null ? false : includes(text, words),
    or: (words: (string | RegExp)[]) =>
      text == null ? false : or(text, words),
    reply,
  };
  return { message, asMessage: message as unknown as Message, reply };
}

/**
 * 待たずに投げられた Promise チェーン（every の immediate 実行など）を流し切る。
 */
export async function flushPromises(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

export function installModule<T extends Module>(module: T, ai: FakeAi) {
  module.init(ai as unknown as 藍);
  const hooks = module.getHooks();
  return { module, hooks };
}
