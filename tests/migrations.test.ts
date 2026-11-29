import loki from 'lokijs';
import { describe, expect, it, vi } from 'vitest';
import type { Meta } from '../src/ai.js';
import {
  CURRENT_SCHEMA_VERSION,
  dedupeByField,
  dedupeContexts,
  migrate,
  removeTimersForModule,
  slimFriendUsers,
} from '../src/database/migrations.js';
import type {
  ContextDoc,
  FriendDoc,
  ModuleDataDoc,
  TimerDoc,
} from '../src/database/repositories.js';

const newDb = () => new loki('migration.db', { autosave: false });

describe('dedupeByField', () => {
  it('keeps the first document for each key', () => {
    const db = newDb();
    const collection = db.addCollection<FriendDoc>('friends', {
      indices: ['userId'],
    });
    collection.insert({ userId: 'u1', user: { id: 'u1' } } as FriendDoc);
    collection.insert({
      userId: 'u1',
      user: { id: 'u1', name: 'dup' },
    } as FriendDoc);
    collection.insert({ userId: 'u2', user: { id: 'u2' } } as FriendDoc);

    const log = vi.fn();
    expect(dedupeByField(collection, 'userId', log)).toBe(1);
    expect(collection.count()).toBe(2);
    expect(collection.findOne({ userId: 'u1' })?.user.name).toBeUndefined();
    expect(log).toHaveBeenCalledOnce();
  });
});

describe('dedupeContexts', () => {
  it('dedupes note and chat contexts independently', () => {
    const db = newDb();
    const collection = db.addCollection<ContextDoc>('contexts', {
      indices: ['noteId', 'userId'],
    });
    collection.insert({ isChat: false, noteId: 'n1', module: 'a', key: 'k' });
    collection.insert({ isChat: false, noteId: 'n1', module: 'b', key: 'k2' });
    collection.insert({ isChat: true, userId: 'u1', module: 'a', key: 'k' });
    collection.insert({ isChat: true, userId: 'u1', module: 'b', key: 'k2' });

    expect(dedupeContexts(collection, () => {})).toBe(2);
    expect(collection.count()).toBe(2);
  });
});

describe('migrate', () => {
  it('is a no-op for an up-to-date schema', () => {
    const db = newDb();
    const meta = { lastWakingAt: 0, schemaVersion: CURRENT_SCHEMA_VERSION };
    const friends = db.addCollection<FriendDoc>('friends');
    const moduleData = db.addCollection<ModuleDataDoc>('moduleData');
    const contexts = db.addCollection<ContextDoc>('contexts');
    const timers = db.addCollection<TimerDoc>('timers');
    friends.insert({ userId: 'u1', user: { id: 'u1' } } as FriendDoc);

    expect(
      migrate({
        meta,
        collections: { friends, moduleData, contexts, timers },
        log: () => {},
      })
    ).toBe(false);
  });

  it('bumps the schema version and cleans duplicates from v1', () => {
    const db = newDb();
    const meta: Meta = { lastWakingAt: 0 };
    const friends = db.addCollection<FriendDoc>('friends');
    const moduleData = db.addCollection<ModuleDataDoc>('moduleData');
    const contexts = db.addCollection<ContextDoc>('contexts');
    const timers = db.addCollection<TimerDoc>('timers');

    friends.insert({ userId: 'u1', user: { id: 'u1' } } as FriendDoc);
    friends.insert({ userId: 'u1', user: { id: 'u1' } } as FriendDoc);
    moduleData.insert({ module: 'aichat', data: {} });
    moduleData.insert({ module: 'aichat', data: {} });
    contexts.insert({ isChat: false, noteId: 'n1', module: 'a', key: 'k' });
    contexts.insert({ isChat: false, noteId: 'n1', module: 'b', key: 'k' });

    const applied = migrate({
      meta,
      collections: { friends, moduleData, contexts, timers },
      log: () => {},
    });

    expect(applied).toBe(true);
    expect(meta.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
    expect(friends.count()).toBe(1);
    expect(moduleData.count()).toBe(1);
    expect(contexts.count()).toBe(1);
  });

  it('removes only update-checker timers when migrating', () => {
    const db = newDb();
    const meta: Meta = { lastWakingAt: 0, schemaVersion: 2 };
    const friends = db.addCollection<FriendDoc>('friends');
    const moduleData = db.addCollection<ModuleDataDoc>('moduleData');
    const contexts = db.addCollection<ContextDoc>('contexts');
    const timers = db.addCollection<TimerDoc>('timers');

    timers.insert({
      id: 'update-1',
      module: 'update-checker',
      insertedAt: 0,
      delay: 1,
    });
    timers.insert({
      id: 'reminder-1',
      module: 'reminder',
      insertedAt: 0,
      delay: 1,
    });
    friends.insert({ userId: 'u1', user: { id: 'u1' } } as FriendDoc);
    friends.insert({ userId: 'u1', user: { id: 'u1' } } as FriendDoc);

    expect(
      migrate({
        meta,
        collections: { friends, moduleData, contexts, timers },
        log: () => {},
      })
    ).toBe(true);

    expect(timers.findOne({ id: 'update-1' })).toBeNull();
    expect(timers.findOne({ id: 'reminder-1' })).not.toBeNull();
    expect(friends.count()).toBe(2);
  });
});

describe('removeTimersForModule', () => {
  it('removes all persisted timers for the module', () => {
    const db = newDb();
    const timers = db.addCollection<TimerDoc>('timers');
    timers.insert({
      id: '1',
      module: 'update-checker',
      insertedAt: 0,
      delay: 1,
    });
    timers.insert({
      id: '2',
      module: 'update-checker',
      insertedAt: 0,
      delay: 1,
    });
    timers.insert({ id: '3', module: 'reminder', insertedAt: 0, delay: 1 });

    expect(removeTimersForModule(timers, 'update-checker', () => {})).toBe(2);
    expect(timers.count()).toBe(1);
    expect(timers.findOne({ id: '3' })).not.toBeNull();
  });
});

describe('slimFriendUsers', () => {
  it('strips extra user fields and sets lastInteractedAt', () => {
    const db = newDb();
    const friends = db.addCollection<FriendDoc>('friends');
    friends.insert({
      userId: 'u1',
      user: {
        id: 'u1',
        username: 'user1',
        host: 'example.com',
        name: 'ユーザー1',
        birthday: '2000-01-01',
        avatarUrl: 'https://example.com/avatar.png',
        emojis: [{ name: 'x', url: 'y' }],
        instance: { name: 'big-object' },
      },
    } as unknown as FriendDoc);

    expect(slimFriendUsers(friends, () => {})).toBe(1);

    const doc = friends.findOne({ userId: 'u1' })!;
    expect(doc.user).toEqual({
      id: 'u1',
      username: 'user1',
      host: 'example.com',
      name: 'ユーザー1',
      birthday: '2000-01-01',
    });
    expect(doc.lastInteractedAt).toBeTypeOf('number');
  });

  it('keeps existing lastInteractedAt', () => {
    const db = newDb();
    const friends = db.addCollection<FriendDoc>('friends');
    friends.insert({
      userId: 'u1',
      user: { id: 'u1', username: 'user1' },
      lastInteractedAt: 123,
    } as FriendDoc);

    slimFriendUsers(friends, () => {});
    expect(friends.findOne({ userId: 'u1' })!.lastInteractedAt).toBe(123);
  });

  it('runs as part of migration from v3', () => {
    const db = newDb();
    const meta: Meta = { lastWakingAt: 0, schemaVersion: 3 };
    const friends = db.addCollection<FriendDoc>('friends');
    const moduleData = db.addCollection<ModuleDataDoc>('moduleData');
    const contexts = db.addCollection<ContextDoc>('contexts');
    const timers = db.addCollection<TimerDoc>('timers');

    friends.insert({
      userId: 'u1',
      user: { id: 'u1', username: 'user1', avatarUrl: 'x' },
    } as unknown as FriendDoc);

    migrate({
      meta,
      collections: { friends, moduleData, contexts, timers },
      log: () => {},
    });

    const doc = friends.findOne({ userId: 'u1' })!;
    expect(doc.user).toEqual({ id: 'u1', username: 'user1' });
    expect(doc.lastInteractedAt).toBeTypeOf('number');
  });
});
