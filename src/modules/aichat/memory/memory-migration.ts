import { randomUUID } from 'node:crypto';
import {
  normalizeMemoryKey,
  normalizeTags,
  sanitizeMemoryContent,
} from './memory-normalize.js';
import type { MemoryEntry, MemoryKind } from './types.js';

type LegacyLokiMemoryFile = {
  collections?: Array<{
    name?: string;
    data?: Array<Record<string, unknown>>;
  }>;
};

const VALID_LEGACY_KINDS = new Set(['fact', 'episode', 'preference']);

function clampImportance(raw: unknown): 1 | 2 | 3 | 4 | 5 {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 3;
  const value = Math.trunc(raw);
  if (value <= 1) return 1;
  if (value >= 5) return 5;
  return value as 1 | 2 | 3 | 4 | 5;
}

/** 旧 Loki `memory.json` の `aichatMemory` を structured memory entry へ変換する。 */
export function migrateLegacyAichatMemory(
  rawMemoryJson: unknown,
  now = Date.now()
): MemoryEntry[] {
  const root = rawMemoryJson as LegacyLokiMemoryFile;
  const collection = root.collections?.find(
    (candidate) => candidate.name === 'aichatMemory'
  );
  if (!collection?.data) return [];

  const entries: MemoryEntry[] = [];
  for (const raw of collection.data) {
    const userId = typeof raw.userId === 'string' ? raw.userId : null;
    const content = sanitizeMemoryContent(raw.content);
    const kind = VALID_LEGACY_KINDS.has(raw.kind as string)
      ? (raw.kind as MemoryKind)
      : null;
    if (!userId || !content || !kind) continue;

    const legacyId = typeof raw.id === 'string' ? raw.id : randomUUID();
    const createdAt =
      typeof raw.createdAt === 'number' && Number.isFinite(raw.createdAt)
        ? Math.trunc(raw.createdAt)
        : now;
    const importance = clampImportance(raw.importance);
    const archived = raw.archivedAt != null || importance <= 2;
    const superseded =
      typeof raw.supersededBy === 'string' && raw.supersededBy !== '';
    const scope = kind === 'episode' ? 'interaction' : 'user';

    entries.push({
      id: `legacy-${legacyId}`,
      schemaVersion: 1,
      scope,
      userId,
      kind,
      content,
      memoryKey:
        normalizeMemoryKey(`legacy:${kind}:${legacyId}`) ||
        `${kind}:legacy:${legacyId}`,
      tags: normalizeTags(raw.tags),
      importance,
      confidence: importance >= 4 ? 0.75 : 0.6,
      firstSeenAt: createdAt,
      lastConfirmedAt: createdAt,
      createdAt,
      updatedAt: now,
      status: archived ? 'archived' : superseded ? 'superseded' : 'active',
      visibility: 'private',
      ...(superseded
        ? { supersededBy: `legacy-${String(raw.supersededBy)}` }
        : {}),
      ...(typeof raw.archivedAt === 'number'
        ? { archivedAt: Math.trunc(raw.archivedAt) }
        : archived
          ? { archivedAt: now }
          : {}),
      source: {
        extraction: 'legacy_migration',
        evidence: 'legacy aichatMemory migration',
      },
    });
  }
  return entries;
}

/** 現行 affinity notes を低confidenceの user fact として移行する。 */
export function migrateAffinityNotes(
  users: Record<string, { userId?: string; notes?: string }>,
  now = Date.now()
): MemoryEntry[] {
  const entries: MemoryEntry[] = [];
  for (const [acct, raw] of Object.entries(users)) {
    const content = sanitizeMemoryContent(raw.notes);
    if (!content) continue;
    const userId = raw.userId;
    if (!userId) continue;
    entries.push({
      id: `affinity-note-${userId}`,
      schemaVersion: 1,
      scope: 'user',
      userId,
      kind: 'fact',
      content,
      memoryKey:
        normalizeMemoryKey(`affinity_note:${acct}`) ||
        `affinity_note:${userId}`,
      tags: ['affinity-note'],
      importance: 2,
      confidence: 0.45,
      firstSeenAt: now,
      lastConfirmedAt: now,
      createdAt: now,
      updatedAt: now,
      status: 'active',
      visibility: 'private',
      source: {
        extraction: 'affinity_note_migration',
        evidence: 'legacy affinity note migration',
      },
    });
  }
  return entries;
}
