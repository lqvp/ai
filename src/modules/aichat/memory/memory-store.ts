import { JsonFileStore } from '../json-file-store.js';
import { normalizeMemoryFile } from './memory-normalize.js';
import type {
  AichatMemoryFile,
  MemoryEntry,
  UserProfileSummary,
} from './types.js';
import { createEmptyMemoryFile } from './types.js';

const MAX_ACTIVE_ENTRIES_PER_USER = 100;
const MAX_ACTIVE_BOT_OBSERVATIONS = 200;
const MAX_EXTRACTION_STATES = 500;

export type MemoryStoreOptions = {
  filePath: string;
  log?: (message: string) => void;
  now?: () => number;
};

export type MemoryUpsertResult = {
  inserted: number;
  confirmed: number;
  superseded: number;
  skipped: number;
};

function sameMemoryIdentity(
  a: MemoryEntry,
  b: Pick<MemoryEntry, 'scope' | 'userId' | 'kind' | 'memoryKey'>
): boolean {
  return (
    a.scope === b.scope &&
    a.userId === b.userId &&
    a.kind === b.kind &&
    a.memoryKey === b.memoryKey
  );
}

function isRetrievable(entry: MemoryEntry, now: number): boolean {
  if (entry.status !== 'active') return false;
  if (entry.supersededBy) return false;
  if (entry.expiresAt != null && entry.expiresAt <= now) return false;
  return true;
}

function enforceRetention(entries: MemoryEntry[], now: number): void {
  const activeByUser = new Map<string, MemoryEntry[]>();
  const activeBot: MemoryEntry[] = [];
  for (const entry of entries) {
    if (!isRetrievable(entry, now)) continue;
    if (entry.scope === 'bot') {
      activeBot.push(entry);
    } else if (entry.userId) {
      const list = activeByUser.get(entry.userId) ?? [];
      list.push(entry);
      activeByUser.set(entry.userId, list);
    }
  }

  const archiveOverflow = (list: MemoryEntry[], limit: number) => {
    if (list.length <= limit) return;
    const sorted = [...list].sort((a, b) => {
      if (a.importance !== b.importance) return a.importance - b.importance;
      return a.lastConfirmedAt - b.lastConfirmedAt;
    });
    for (const entry of sorted.slice(0, list.length - limit)) {
      entry.status = 'archived';
      entry.archivedAt = now;
      entry.updatedAt = now;
    }
  };

  for (const list of activeByUser.values()) {
    archiveOverflow(list, MAX_ACTIVE_ENTRIES_PER_USER);
  }
  archiveOverflow(activeBot, MAX_ACTIVE_BOT_OBSERVATIONS);
}

function pruneExtractionStates(file: AichatMemoryFile): void {
  const entries = Object.entries(file.extractionStates).sort(
    (a, b) => b[1].updatedAt - a[1].updatedAt
  );
  file.extractionStates = Object.fromEntries(
    entries.slice(0, MAX_EXTRACTION_STATES)
  );
}

/**
 * aichat-memory.json の永続化と、dedupe/supersede/retention を担う。
 */
export class AichatMemoryStore {
  private readonly store: JsonFileStore<AichatMemoryFile>;
  private readonly now: () => number;

  constructor(options: MemoryStoreOptions) {
    this.now = options.now ?? (() => Date.now());
    this.store = new JsonFileStore<AichatMemoryFile>({
      filePath: options.filePath,
      createDefault: createEmptyMemoryFile,
      normalize: normalizeMemoryFile,
      log: options.log,
      now: options.now,
    });
  }

  public async load(): Promise<AichatMemoryFile> {
    return this.store.load();
  }

  public async getEntries(): Promise<MemoryEntry[]> {
    return (await this.store.load()).entries;
  }

  public async getProfileSummary(
    userId: string
  ): Promise<UserProfileSummary | null> {
    return (await this.store.load()).profileSummaries[userId] ?? null;
  }

  public async getExtractionHistoryLength(sessionKey: string): Promise<number> {
    return (
      (await this.store.load()).extractionStates[sessionKey]?.historyLength ?? 0
    );
  }

  public async markExtracted(
    sessionKey: string,
    historyLength: number
  ): Promise<void> {
    const now = this.now();
    await this.store.update((current) => {
      current.extractionStates[sessionKey] = {
        historyLength,
        updatedAt: now,
      };
      current.updatedAt = now;
      pruneExtractionStates(current);
      return { next: current, result: undefined };
    });
  }

  public async upsertEntries(
    entries: MemoryEntry[]
  ): Promise<MemoryUpsertResult> {
    if (entries.length === 0) {
      return { inserted: 0, confirmed: 0, superseded: 0, skipped: 0 };
    }
    const now = this.now();
    return this.store.update((current) => {
      const result: MemoryUpsertResult = {
        inserted: 0,
        confirmed: 0,
        superseded: 0,
        skipped: 0,
      };

      for (const incoming of entries) {
        if (!incoming.content || !incoming.memoryKey) {
          result.skipped++;
          continue;
        }
        if (
          incoming.userId != null &&
          current.memoryOptOutUsers?.[incoming.userId] != null
        ) {
          result.skipped++;
          continue;
        }
        const existing = current.entries.find(
          (entry) =>
            sameMemoryIdentity(entry, incoming) &&
            entry.status === 'active' &&
            !entry.supersededBy
        );

        if (
          existing &&
          existing.content.normalize('NFKC') ===
            incoming.content.normalize('NFKC')
        ) {
          existing.lastConfirmedAt = Math.max(
            existing.lastConfirmedAt,
            incoming.lastConfirmedAt
          );
          existing.confidence = Math.max(
            existing.confidence,
            incoming.confidence
          );
          if (
            (existing.visibility ?? 'private') === 'private' &&
            incoming.visibility === 'public'
          ) {
            existing.visibility = 'public';
          }
          existing.updatedAt = now;
          result.confirmed++;
          continue;
        }

        if (existing) {
          existing.status = 'superseded';
          existing.supersededBy = incoming.id;
          existing.updatedAt = now;
          result.superseded++;
        }

        current.entries.push({ ...incoming, updatedAt: now });
        result.inserted++;
      }

      enforceRetention(current.entries, now);
      current.updatedAt = now;
      return { next: current, result };
    });
  }

  public async setProfileSummary(summary: UserProfileSummary): Promise<void> {
    const now = this.now();
    await this.store.update((current) => {
      current.profileSummaries[summary.userId] = { ...summary };
      current.updatedAt = now;
      return { next: current, result: undefined };
    });
  }

  public async archiveUserEntries(userId: string): Promise<number> {
    const now = this.now();
    return this.store.update((current) => {
      let count = 0;
      for (const entry of current.entries) {
        if (entry.userId !== userId || entry.status !== 'active') continue;
        entry.status = 'archived';
        entry.archivedAt = now;
        entry.updatedAt = now;
        count++;
      }
      delete current.profileSummaries[userId];
      current.updatedAt = now;
      return { next: current, result: count, write: count > 0 };
    });
  }

  public async isMemoryOptedOut(userId: string): Promise<boolean> {
    return (await this.store.load()).memoryOptOutUsers?.[userId] != null;
  }

  public async setMemoryOptOut(
    userId: string,
    optedOut: boolean
  ): Promise<void> {
    const now = this.now();
    await this.store.update((current) => {
      current.memoryOptOutUsers ??= {};
      if (optedOut) {
        current.memoryOptOutUsers[userId] = now;
      } else {
        delete current.memoryOptOutUsers[userId];
      }
      current.updatedAt = now;
      return { next: current, result: undefined };
    });
  }

  public async markLegacyImportCompleted(): Promise<void> {
    const now = this.now();
    await this.store.update((current) => {
      current.legacyImportCompletedAt = now;
      current.updatedAt = now;
      return { next: current, result: undefined };
    });
  }
}
