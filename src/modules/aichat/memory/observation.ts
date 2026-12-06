import { randomUUID } from 'node:crypto';
import { truncateCodePoints } from '@/utils/unicode.js';
import {
  normalizeMemoryKey,
  sanitizeMemoryContent,
} from './memory-normalize.js';
import type { MemoryEntry } from './types.js';

const DAY_MS = 86_400_000;

/** bot自身の行動を、ユーザー属性と混ざらない短期 observation memory にする。 */
export function createBotActionObservation(params: {
  action: 'wander_reply' | 'wander_post';
  text: string;
  noteId: string;
  now?: number;
  retentionDays?: number;
  visibility?: string;
}): MemoryEntry | null {
  const now = params.now ?? Date.now();
  // 非公開投稿は閲覧権限をmemory retrieval側で判定できないため保存しない。
  if (params.visibility !== 'public') return null;
  const body = sanitizeMemoryContent(params.text);
  if (!body) return null;
  const clipped = truncateCodePoints(body, 120);
  const actionLabel =
    params.action === 'wander_reply'
      ? 'TL散策で返信した'
      : 'TL散策で独り言を投稿した';
  const content = `自分は${actionLabel}: ${clipped}`;
  const retentionDays = params.retentionDays ?? 14;
  return {
    id: randomUUID(),
    schemaVersion: 1,
    scope: 'bot',
    kind: 'observation',
    content,
    memoryKey:
      normalizeMemoryKey(`bot_action:${params.action}:${params.noteId}`) ||
      `bot_action:${params.noteId}`,
    tags: ['bot-action', 'wander', params.action],
    importance: 2,
    confidence: 1,
    firstSeenAt: now,
    lastConfirmedAt: now,
    createdAt: now,
    updatedAt: now,
    expiresAt: now + retentionDays * DAY_MS,
    status: 'active',
    visibility: params.visibility === 'public' ? 'public' : 'private',
    source: {
      extraction: 'bot-action',
      noteIds: [params.noteId],
      evidence: clipped,
    },
  };
}
