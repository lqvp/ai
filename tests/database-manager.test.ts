import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import loki from 'lokijs';
import { afterEach, describe, expect, it } from 'vitest';
import DatabaseManager from '../src/database/DatabaseManager.js';
import { CURRENT_SCHEMA_VERSION } from '../src/database/migrations.js';

const tempDirs: string[] = [];

function createManager(db: DatabaseManager['db']): DatabaseManager {
  const manager = Object.create(DatabaseManager.prototype) as DatabaseManager;
  manager.db = db;
  (manager as unknown as { log: (message: string) => void }).log = () => {};
  return manager;
}

async function waitForCondition(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('Timed out waiting for condition');
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('DatabaseManager.close', () => {
  it('waits for the final asynchronous LokiJS save', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-db-close-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'memory.json');
    const db = new loki(file, {
      autosave: true,
      autosaveInterval: 60_000,
    });
    const collection = db.addCollection<{ value: number }>('test');
    collection.insert({ value: 42 });

    const manager = createManager(db);

    await manager.close();

    expect(existsSync(file)).toBe(true);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      collections: Array<{ name: string; data: Array<{ value: number }> }>;
    };
    const savedCollection = saved.collections.find((c) => c.name === 'test');
    expect(savedCollection?.data[0]?.value).toBe(42);
  });

  it('waits for an autosave that is already in flight', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-db-close-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'memory.json');
    const fsAdapter = new loki.LokiFsAdapter();
    let saveStarted = false;
    let releaseSave!: () => void;
    const saveGate = new Promise<void>((resolve) => {
      releaseSave = resolve;
    });
    const adapter: LokiPersistenceAdapter = {
      saveDatabase(dbname, dbstring, callback) {
        saveStarted = true;
        fsAdapter.saveDatabase(dbname, dbstring, (err) => {
          void saveGate.then(() => callback(err));
        });
      },
      loadDatabase(dbname, callback) {
        fsAdapter.loadDatabase(dbname, callback);
      },
      deleteDatabase(dbname, callback) {
        fsAdapter.deleteDatabase(dbname, callback);
      },
    };

    const db = new loki(file, {
      adapter,
      autosave: true,
      autosaveInterval: 10,
    });
    const collection = db.addCollection<{ value: number }>('test');
    collection.insert({ value: 42 });
    await waitForCondition(() => saveStarted);

    const manager = createManager(db);
    let closed = false;
    const closePromise = manager.close().then(() => {
      closed = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(closed).toBe(false);

    releaseSave();
    await closePromise;
    expect(closed).toBe(true);

    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      collections: Array<{ name: string; data: Array<{ value: number }> }>;
    };
    const savedCollection = saved.collections.find((c) => c.name === 'test');
    expect(savedCollection?.data[0]?.value).toBe(42);
  });
});

describe('DatabaseManager migration backup', () => {
  it('skips migration and retention when the backup cannot be written', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-db-backup-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'memory.json');
    writeFileSync(file, '{}');
    // バックアップ先と同名のディレクトリを置き、copyFileSync を失敗させる
    mkdirSync(`${file}.v3.bak`);

    const db = new loki(file, { autosave: false });
    const meta = db.addCollection<{
      lastWakingAt: number;
      schemaVersion?: number;
    }>('meta');
    meta.insert({ lastWakingAt: 0, schemaVersion: 3 });
    const friends = db.addCollection('friends');
    const staleFriend = {
      userId: 'stale',
      user: { id: 'stale', username: 'stale', avatarUrl: 'x' },
      lastInteractedAt: 0,
    };
    friends.insert(staleFriend);

    const manager = createManager(db);
    (manager as unknown as { filePath: string }).filePath = file;

    (
      manager as unknown as { initializeCollections(): void }
    ).initializeCollections();

    // バックアップ失敗時は移行しない: スキーマ版と縮小前のuserが残る
    expect(manager.getMeta().schemaVersion).toBe(3);
    const doc = manager.friends.findOne({ userId: 'stale' }) as unknown as {
      user: { avatarUrl?: string };
    };
    expect(doc.user.avatarUrl).toBe('x');
    // retention もスキップされる: 休眠フレンドが残る
    expect(manager.friends.findOne({ userId: 'stale' })).not.toBeNull();
  });

  it('backs up the pre-migration content before migrating', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'ai-db-backup-'));
    tempDirs.push(dir);
    const file = path.join(dir, 'memory.json');
    // 移行前スキーマを模した内容(縮小前のfat userを含む)を書いておく。
    // バックアップがこの内容を保持していれば、移行後の状態ではなく
    // 移行前の状態が退避されていることになる。
    const preMigrationContent = JSON.stringify({
      collections: [
        {
          name: 'friends',
          data: [
            {
              userId: 'u1',
              user: { id: 'u1', username: 'user1', avatarUrl: 'fat' },
            },
          ],
        },
      ],
    });
    writeFileSync(file, preMigrationContent);

    const db = new loki(file, { autosave: false });
    const meta = db.addCollection<{
      lastWakingAt: number;
      schemaVersion?: number;
    }>('meta');
    meta.insert({ lastWakingAt: 0, schemaVersion: 3 });
    const friends = db.addCollection('friends');
    friends.insert({
      userId: 'u1',
      user: { id: 'u1', username: 'user1', avatarUrl: 'fat' },
    });

    const manager = createManager(db);
    (manager as unknown as { filePath: string }).filePath = file;

    (
      manager as unknown as { initializeCollections(): void }
    ).initializeCollections();

    // バックアップには移行前の fat user が残っている
    expect(existsSync(`${file}.v3.bak`)).toBe(true);
    const backup = readFileSync(`${file}.v3.bak`, 'utf8');
    expect(backup).toBe(preMigrationContent);
    // インメモリ側は移行済みで縮小されている
    const doc = manager.friends.findOne({ userId: 'u1' }) as unknown as {
      user: { avatarUrl?: string };
    };
    expect(doc.user.avatarUrl).toBeUndefined();
    expect(manager.getMeta().schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
  });
});
