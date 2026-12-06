import { tokenizeForRetrieval } from './memory-normalize.js';
import type { MemoryEntry } from './types.js';

export type MemoryRetrievalOptions = {
  userId: string;
  queryText: string;
  now?: number;
  maxUserEntries?: number;
  maxObservations?: number;
  includePrivate?: boolean;
};

export type MemoryRetrievalResult = {
  userEntries: MemoryEntry[];
  observations: MemoryEntry[];
};

const DAY_MS = 86_400_000;

function isRetrievable(entry: MemoryEntry, now: number): boolean {
  return (
    entry.status === 'active' &&
    !entry.supersededBy &&
    (entry.expiresAt == null || entry.expiresAt > now)
  );
}

function overlapScore(entry: MemoryEntry, queryTokens: Set<string>): number {
  if (queryTokens.size === 0) return 0;
  let score = 0;
  const contentTokens = tokenizeForRetrieval(entry.content);
  for (const tag of entry.tags) {
    const normalizedTag = tag.toLowerCase();
    if (queryTokens.has(normalizedTag)) score += 3;
    for (const token of tokenizeForRetrieval(tag)) {
      if (queryTokens.has(token)) score += 2;
    }
  }
  for (const token of contentTokens) {
    if (queryTokens.has(token)) score += token.length >= 4 ? 1.5 : 0.8;
  }
  return score;
}

function recencyScore(entry: MemoryEntry, now: number): number {
  const ageDays = Math.max(0, now - entry.lastConfirmedAt) / DAY_MS;
  if (ageDays <= 1) return 2;
  if (ageDays <= 7) return 1.4;
  if (ageDays <= 30) return 0.8;
  if (ageDays <= 180) return 0.3;
  return 0;
}

function expiryUrgencyScore(entry: MemoryEntry, now: number): number {
  if (entry.expiresAt == null) return 0;
  const remainingDays = (entry.expiresAt - now) / DAY_MS;
  if (remainingDays <= 2) return 2;
  if (remainingDays <= 7) return 1.2;
  if (remainingDays <= 30) return 0.5;
  return 0;
}

export function scoreMemoryForQuery(
  entry: MemoryEntry,
  queryTokens: Set<string>,
  now: number
): number {
  const overlap = overlapScore(entry, queryTokens);
  const ongoingBonus =
    entry.kind === 'project' || entry.kind === 'event' ? 1.5 : 0;
  const episodePenalty = entry.kind === 'episode' && overlap === 0 ? -4 : 0;
  return (
    entry.importance * 1.5 +
    entry.confidence * 1.5 +
    overlap +
    ongoingBonus +
    recencyScore(entry, now) +
    expiryUrgencyScore(entry, now) +
    episodePenalty
  );
}

function hasQueryRelevance(
  entry: MemoryEntry,
  queryTokens: Set<string>,
  now: number
): boolean {
  const overlap = overlapScore(entry, queryTokens);
  if (overlap > 0) return true;
  if (entry.kind === 'project' || entry.kind === 'event') {
    const recentlyConfirmed = now - entry.lastConfirmedAt <= 14 * DAY_MS;
    const expiringSoon =
      entry.expiresAt != null && entry.expiresAt - now <= 14 * DAY_MS;
    return entry.importance >= 4 && (recentlyConfirmed || expiringSoon);
  }
  // 呼称・応答スタイルなど importance の高い preference は会話全体に効く
  return entry.kind === 'preference' && entry.importance >= 4;
}

/** 関連度の高い user/interaction memory と、控えめな bot observation を選ぶ。 */
export function retrieveRelevantMemories(
  entries: MemoryEntry[],
  options: MemoryRetrievalOptions
): MemoryRetrievalResult {
  const now = options.now ?? Date.now();
  const maxUserEntries = options.maxUserEntries ?? 4;
  const maxObservations = options.maxObservations ?? 2;
  const queryTokens = tokenizeForRetrieval(options.queryText);

  const userCandidates = entries.filter(
    (entry) =>
      entry.userId === options.userId &&
      entry.scope !== 'bot' &&
      (options.includePrivate === true ||
        (entry.visibility ?? 'private') === 'public') &&
      isRetrievable(entry, now) &&
      hasQueryRelevance(entry, queryTokens, now)
  );
  const observationCandidates = entries.filter(
    (entry) =>
      entry.scope === 'bot' &&
      (options.includePrivate === true ||
        (entry.visibility ?? 'private') === 'public') &&
      isRetrievable(entry, now) &&
      overlapScore(entry, queryTokens) > 0
  );

  const sortByScore = (a: MemoryEntry, b: MemoryEntry) => {
    const diff =
      scoreMemoryForQuery(b, queryTokens, now) -
      scoreMemoryForQuery(a, queryTokens, now);
    if (diff !== 0) return diff;
    return b.lastConfirmedAt - a.lastConfirmedAt;
  };

  return {
    userEntries: userCandidates.sort(sortByScore).slice(0, maxUserEntries),
    observations: observationCandidates
      .sort(sortByScore)
      .slice(0, maxObservations),
  };
}
