import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import loki from 'lokijs';
import { afterEach, describe, expect, it } from 'vitest';
import DatabaseManager from '../src/database/DatabaseManager.js';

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
    const adapter = {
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
      adapter: adapter as never,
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
