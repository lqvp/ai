import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import loki from 'lokijs';
import { afterEach, describe, expect, it } from 'vitest';
import DatabaseManager from '../src/database/DatabaseManager.js';

const tempDirs: string[] = [];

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

    const manager = Object.create(DatabaseManager.prototype) as DatabaseManager;
    manager.db = db;
    (manager as unknown as { log: (message: string) => void }).log = () => {};

    await manager.close();

    expect(existsSync(file)).toBe(true);
    const saved = JSON.parse(readFileSync(file, 'utf8')) as {
      collections: Array<{ name: string; data: Array<{ value: number }> }>;
    };
    const savedCollection = saved.collections.find((c) => c.name === 'test');
    expect(savedCollection?.data[0]?.value).toBe(42);
  });
});
