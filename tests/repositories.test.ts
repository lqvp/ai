import loki from 'lokijs';
import { describe, expect, it } from 'vitest';
import {
  ContextRepository,
  FriendRepository,
  ModuleDataRepository,
  TimerRepository,
} from '../src/database/repositories.js';
import type { FriendDoc } from '../src/friend.js';
import type { User } from '../src/misskey/types.js';

function createDb<T extends object>(
  name: string,
  indices: (keyof T & string)[]
) {
  const db = new loki('test.db');
  return db.addCollection<T>(name, { indices });
}

const user = (id: string): User =>
  ({ id, username: `user${id}`, host: null }) as unknown as User;

describe('FriendRepository', () => {
  it('creates once and merges subsequent updates', () => {
    const repo = new FriendRepository(
      createDb<FriendDoc>('friends', ['userId'])
    );
    const created = repo.upsert(user('1'));
    expect(created.userId).toBe('1');

    const updated = repo.upsert({ ...user('1'), name: '藍' });
    expect(updated.user.name).toBe('藍');
    expect(repo.all()).toHaveLength(1);
  });

  it('stores only slim user fields and touches lastInteractedAt', () => {
    const repo = new FriendRepository(
      createDb<FriendDoc>('friends', ['userId'])
    );
    const before = Date.now();
    const created = repo.upsert({
      ...user('1'),
      avatarUrl: 'https://example.com/a.png',
      emojis: [{ name: 'x', url: 'y' }],
    } as unknown as User);

    expect(created.user).toEqual({ id: '1', username: 'user1', host: null });
    expect(created.lastInteractedAt).toBeGreaterThanOrEqual(before);
  });

  it('does not overwrite existing fields with undefined on update', () => {
    const repo = new FriendRepository(
      createDb<FriendDoc>('friends', ['userId'])
    );
    repo.upsert({ ...user('1'), birthday: '2000-01-01' } as unknown as User);
    const updated = repo.upsert(user('1'));

    expect(updated.user.birthday).toBe('2000-01-01');
  });

  it('removeInactiveFriends removes only inactive low-relation friends', () => {
    const repo = new FriendRepository(
      createDb<FriendDoc>('friends', ['userId'])
    );
    const year = 365 * 24 * 60 * 60 * 1000;
    const now = Date.now();
    const insert = (doc: Partial<FriendDoc> & { userId: string }) =>
      repo['collection'].insertOne({
        user: { id: doc.userId, username: doc.userId },
        ...doc,
      } as FriendDoc);

    insert({ userId: 'stale', lastInteractedAt: now - year - 1000 });
    insert({ userId: 'recent', lastInteractedAt: now - 1000 });
    insert({
      userId: 'married',
      lastInteractedAt: now - year - 1000,
      married: true,
    });
    insert({ userId: 'loved', lastInteractedAt: now - year - 1000, love: 50 });
    insert({
      userId: 'named',
      lastInteractedAt: now - year - 1000,
      name: 'あだ名',
    });
    insert({
      userId: 'reminded',
      lastInteractedAt: now - year - 1000,
    });
    insert({
      userId: 'gamedata',
      lastInteractedAt: now - year - 1000,
      perModulesData: { reversi: { lastPlayedAt: '2026-01-01' } },
    });

    expect(repo.removeInactiveFriends(year, now, new Set(['reminded']))).toBe(
      1
    );
    expect(repo.findById('stale')).toBeNull();
    expect(repo.findById('recent')).not.toBeNull();
    expect(repo.findById('married')).not.toBeNull();
    expect(repo.findById('loved')).not.toBeNull();
    expect(repo.findById('named')).not.toBeNull();
    expect(repo.findById('reminded')).not.toBeNull();
    expect(repo.findById('gamedata')).not.toBeNull();
  });
});

describe('ContextRepository', () => {
  it('finds note and chat contexts', () => {
    const repo = new ContextRepository(
      createDb('contexts', ['noteId', 'userId', 'module'])
    );
    repo.insert({ isChat: false, noteId: 'n1', module: 'a', key: 'k' });
    repo.insert({ isChat: true, userId: 'u1', module: 'a', key: 'k' });

    expect(repo.findForNote('n1')?.module).toBe('a');
    expect(repo.findForNote(null)).toBeNull();
    expect(repo.findForChat('u1')?.isChat).toBe(true);
  });

  it('replaces an existing subscription for the same target', () => {
    const repo = new ContextRepository(createDb('contexts', ['noteId']));
    repo.subscribe({ isChat: false, noteId: 'n1', module: 'a', key: 'a1' });
    repo.subscribe({ isChat: false, noteId: 'n1', module: 'b', key: 'b1' });

    expect(repo.findForNote('n1')?.module).toBe('b');
  });

  it('replaces a chat subscription from the same user', () => {
    const repo = new ContextRepository(createDb('contexts', ['userId']));
    repo.subscribe({ isChat: true, userId: 'u1', module: 'a', key: 'a1' });
    repo.subscribe({ isChat: true, userId: 'u1', module: 'b', key: 'b1' });

    expect(repo.findForChat('u1')?.key).toBe('b1');
  });

  it('removes by module and key', () => {
    const repo = new ContextRepository(createDb('contexts', ['module']));
    repo.insert({ isChat: false, noteId: 'n1', module: 'a', key: 'k' });
    repo.insert({ isChat: false, noteId: 'n2', module: 'a', key: 'k2' });

    expect(repo.findByModule('a')).toHaveLength(2);

    repo.removeByNoteId('a', 'n1');
    expect(repo.findForNote('n1')).toBeNull();

    repo.insert({ isChat: false, noteId: 'n1', module: 'a', key: 'k' });
    repo.removeByKey('a', 'k');
    expect(repo.findForNote('n1')).toBeNull();

    expect(repo.removeByModule('a')).toBe(1);
    expect(repo.findForNote('n2')).toBeNull();
  });
});

describe('TimerRepository', () => {
  it('returns only due timers', () => {
    const repo = new TimerRepository(createDb('timers', ['insertedAt']));
    repo.insert({ id: '1', module: 'a', insertedAt: 0, delay: 100 });
    repo.insert({ id: '2', module: 'a', insertedAt: 0, delay: 10_000 });

    expect(repo.due(500).map((t) => t.id)).toEqual(['1']);
  });
});

describe('ModuleDataRepository', () => {
  it('ensures a single document per module', () => {
    const repo = new ModuleDataRepository(createDb('moduleData', ['module']));
    const first = repo.ensure('aichat');
    first.data.counter = 1;
    repo.save(first);

    const second = repo.ensure('aichat');
    expect(second.data.counter).toBe(1);
  });
});
