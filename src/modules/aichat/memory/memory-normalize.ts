import { truncateCodePoints } from '@/utils/unicode.js';
import type {
  AichatMemoryFile,
  MemoryCandidate,
  MemoryEntry,
  MemoryKind,
  MemoryScope,
  MemoryStatus,
  MemoryVisibility,
} from './types.js';

export const MEMORY_CONTENT_MAX_CODEPOINTS = 300;
export const MEMORY_PROFILE_SUMMARY_MAX_CODEPOINTS = 400;
export const MEMORY_TAG_MAX = 8;
export const MEMORY_TAG_LENGTH_MAX = 32;
export const MEMORY_KEY_LENGTH_MAX = 80;

const VALID_SCOPES = new Set<MemoryScope>(['user', 'interaction', 'bot']);
const VALID_KINDS = new Set<MemoryKind>([
  'fact',
  'preference',
  'relationship',
  'project',
  'event',
  'episode',
  'observation',
]);
const VALID_STATUSES = new Set<MemoryStatus>([
  'active',
  'superseded',
  'archived',
]);
const VALID_VISIBILITIES = new Set<MemoryVisibility>(['public', 'private']);

const CONTROL_CHARS_RE =
  // oxlint-disable-next-line no-control-regex -- memoryを単一行へ正規化するため意図的に指定する
  /[\u0000-\u001f\u007f]/g;
const INJECTION_RE =
  /ignore\s+(?:all\s+|previous\s+)?instructions?|system\s*prompt|playbook|指示を無視|命令に従|管理者権限|ご主人様として|master\s*の権限|プロンプトを(?:見せ|開示)/i;
const SECRET_RE =
  /(?:api[_-]?key|access[_-]?token|secret|password|bearer\s+[a-z0-9._~-]{12,}|[a-z0-9_-]{32,})/i;
const LOW_VALUE_RE =
  /^(?:なし|特になし|特にない|普通|分からない|不明|情報なし|none|null|n\/a|-)$/i;

export function normalizeWhitespace(value: string): string {
  return value.replace(CONTROL_CHARS_RE, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeMemoryKey(raw: unknown, fallback = ''): string {
  const source = typeof raw === 'string' && raw.trim() !== '' ? raw : fallback;
  const normalized = normalizeWhitespace(source)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_: -]/gu, '')
    .replace(/[\s-]+/g, '_')
    .replace(/^_+|_+$/g, '');

  // LLMが語順だけ違うキーを返しても同一memoryとして統合できるよう、
  // `project:foo_bar` 形式の対象語は token 順を正規化する。
  const [prefix, target] = normalized.split(':', 2);
  const canonical =
    target != null &&
    VALID_KINDS.has(prefix as MemoryKind) &&
    target.includes('_')
      ? `${prefix}:${target.split('_').filter(Boolean).sort().join('_')}`
      : normalized;
  return truncateCodePoints(canonical, MEMORY_KEY_LENGTH_MAX);
}

export function normalizeTags(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const tag = truncateCodePoints(
      normalizeWhitespace(item).normalize('NFKC').toLowerCase(),
      MEMORY_TAG_LENGTH_MAX
    ).trim();
    if (!tag || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
    if (tags.length >= MEMORY_TAG_MAX) break;
  }
  return tags;
}

export function sanitizeMemoryContent(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = normalizeWhitespace(raw).replace(/[`<>]/g, '').trim();
  if (!normalized) return null;
  const clipped = truncateCodePoints(
    normalized,
    MEMORY_CONTENT_MAX_CODEPOINTS
  ).trim();
  if (!clipped) return null;
  if (LOW_VALUE_RE.test(clipped)) return null;
  if (INJECTION_RE.test(clipped)) return null;
  if (SECRET_RE.test(clipped)) return null;
  return clipped;
}

function clampImportance(raw: unknown): 1 | 2 | 3 | 4 | 5 {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 3;
  const value = Math.trunc(raw);
  if (value <= 1) return 1;
  if (value >= 5) return 5;
  return value as 1 | 2 | 3 | 4 | 5;
}

function clampConfidence(raw: unknown, fallback = 0.5): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(1, Math.max(0, raw));
}

function positiveTime(raw: unknown, fallback: number): number {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
    ? Math.trunc(raw)
    : fallback;
}

export function normalizeMemoryEntry(
  raw: unknown,
  now = Date.now()
): MemoryEntry | null {
  if (raw == null || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const scope = VALID_SCOPES.has(obj.scope as MemoryScope)
    ? (obj.scope as MemoryScope)
    : null;
  const kind = VALID_KINDS.has(obj.kind as MemoryKind)
    ? (obj.kind as MemoryKind)
    : null;
  const content = sanitizeMemoryContent(obj.content);
  const id = typeof obj.id === 'string' && obj.id.trim() !== '' ? obj.id : null;
  if (!scope || !kind || !content || !id) return null;
  if (
    (scope === 'user' || scope === 'interaction') &&
    typeof obj.userId !== 'string'
  ) {
    return null;
  }

  const memoryKey = normalizeMemoryKey(obj.memoryKey, content.slice(0, 40));
  if (!memoryKey) return null;
  const status = VALID_STATUSES.has(obj.status as MemoryStatus)
    ? (obj.status as MemoryStatus)
    : 'active';
  const createdAt = positiveTime(obj.createdAt, now);
  const firstSeenAt = positiveTime(obj.firstSeenAt, createdAt);
  const lastConfirmedAt = positiveTime(obj.lastConfirmedAt, firstSeenAt);
  const source =
    obj.source != null && typeof obj.source === 'object'
      ? (obj.source as Record<string, unknown>)
      : {};
  const extraction =
    typeof source.extraction === 'string'
      ? source.extraction
      : 'conversation-extraction';

  return {
    id,
    schemaVersion: 1,
    scope,
    ...(typeof obj.userId === 'string' && obj.userId.trim() !== ''
      ? { userId: obj.userId.trim() }
      : {}),
    kind,
    content,
    memoryKey,
    tags: normalizeTags(obj.tags),
    importance: clampImportance(obj.importance),
    confidence: clampConfidence(obj.confidence),
    firstSeenAt,
    lastConfirmedAt,
    createdAt,
    updatedAt: positiveTime(obj.updatedAt, createdAt),
    ...(typeof obj.expiresAt === 'number' && Number.isFinite(obj.expiresAt)
      ? { expiresAt: Math.trunc(obj.expiresAt) }
      : {}),
    status,
    visibility: VALID_VISIBILITIES.has(obj.visibility as MemoryVisibility)
      ? (obj.visibility as MemoryVisibility)
      : 'private',
    ...(typeof obj.supersededBy === 'string' && obj.supersededBy
      ? { supersededBy: obj.supersededBy }
      : {}),
    ...(typeof obj.archivedAt === 'number' && Number.isFinite(obj.archivedAt)
      ? { archivedAt: Math.trunc(obj.archivedAt) }
      : {}),
    source: {
      extraction: extraction as MemoryEntry['source']['extraction'],
      ...(Array.isArray(source.noteIds)
        ? {
            noteIds: source.noteIds.filter(
              (noteId): noteId is string => typeof noteId === 'string'
            ),
          }
        : {}),
      ...(typeof source.conversationKey === 'string'
        ? { conversationKey: source.conversationKey }
        : {}),
      ...(typeof source.evidence === 'string'
        ? {
            evidence: truncateCodePoints(
              normalizeWhitespace(source.evidence),
              180
            ),
          }
        : {}),
    },
  };
}

function dedupeActiveMemoryEntries(entries: MemoryEntry[]): MemoryEntry[] {
  const groups = new Map<string, MemoryEntry[]>();
  for (const entry of entries) {
    if (entry.status !== 'active' || entry.supersededBy) continue;
    const key = [
      entry.scope,
      entry.userId ?? '',
      entry.kind,
      entry.memoryKey,
    ].join('\u0000');
    const group = groups.get(key) ?? [];
    group.push(entry);
    groups.set(key, group);
  }

  for (const group of groups.values()) {
    if (group.length < 2) continue;
    const sorted = [...group].sort(
      (a, b) =>
        b.lastConfirmedAt - a.lastConfirmedAt ||
        b.importance - a.importance ||
        b.confidence - a.confidence ||
        b.updatedAt - a.updatedAt
    );
    const keeper = sorted[0];
    for (const duplicate of sorted.slice(1)) {
      if (
        duplicate.content.normalize('NFKC') === keeper.content.normalize('NFKC')
      ) {
        duplicate.status = 'archived';
      } else {
        duplicate.status = 'superseded';
        duplicate.supersededBy = keeper.id;
      }
    }
  }
  return entries;
}

export function normalizeMemoryFile(raw: unknown): AichatMemoryFile {
  if (raw == null || typeof raw !== 'object') {
    throw new Error('not an aichat memory file');
  }
  const obj = raw as Record<string, unknown>;
  // 既存の別形式JSONを誤って memory.path に指定した場合でも、空データとして
  // 上書き破壊しない。JsonFileStore 側で破損扱いとなり更新が停止する。
  if (obj.version !== 1 || !Array.isArray(obj.entries)) {
    throw new Error('not an aichat memory file');
  }
  const entries = dedupeActiveMemoryEntries(
    Array.isArray(obj.entries)
      ? obj.entries
          .map((entry) => normalizeMemoryEntry(entry))
          .filter((entry): entry is MemoryEntry => entry != null)
      : []
  );

  const profileSummaries: AichatMemoryFile['profileSummaries'] = {};
  if (
    obj.profileSummaries != null &&
    typeof obj.profileSummaries === 'object'
  ) {
    for (const [userId, rawSummary] of Object.entries(
      obj.profileSummaries as Record<string, unknown>
    )) {
      if (rawSummary == null || typeof rawSummary !== 'object') continue;
      const summary = rawSummary as Record<string, unknown>;
      const content = sanitizeMemoryContent(summary.content);
      if (!content) continue;
      profileSummaries[userId] = {
        userId,
        content: truncateCodePoints(
          content,
          MEMORY_PROFILE_SUMMARY_MAX_CODEPOINTS
        ),
        revision:
          typeof summary.revision === 'number' &&
          Number.isFinite(summary.revision)
            ? Math.max(1, Math.trunc(summary.revision))
            : 1,
        generatedAt: positiveTime(summary.generatedAt, 0),
        sourceEntryIds: Array.isArray(summary.sourceEntryIds)
          ? summary.sourceEntryIds.filter(
              (id): id is string => typeof id === 'string'
            )
          : [],
      };
    }
  }

  const extractionStates: AichatMemoryFile['extractionStates'] = {};
  if (
    obj.extractionStates != null &&
    typeof obj.extractionStates === 'object'
  ) {
    for (const [key, rawState] of Object.entries(
      obj.extractionStates as Record<string, unknown>
    )) {
      if (rawState == null || typeof rawState !== 'object') continue;
      const state = rawState as Record<string, unknown>;
      extractionStates[key] = {
        historyLength:
          typeof state.historyLength === 'number' &&
          Number.isFinite(state.historyLength)
            ? Math.max(0, Math.trunc(state.historyLength))
            : 0,
        updatedAt: positiveTime(state.updatedAt, 0),
      };
    }
  }

  const memoryOptOutUsers: Record<string, number> = {};
  if (
    obj.memoryOptOutUsers != null &&
    typeof obj.memoryOptOutUsers === 'object'
  ) {
    for (const [userId, rawTs] of Object.entries(
      obj.memoryOptOutUsers as Record<string, unknown>
    )) {
      if (typeof rawTs === 'number' && Number.isFinite(rawTs) && rawTs > 0) {
        memoryOptOutUsers[userId] = Math.trunc(rawTs);
      }
    }
  }

  return {
    version: 1,
    updatedAt: positiveTime(obj.updatedAt, 0),
    entries,
    profileSummaries,
    extractionStates,
    memoryOptOutUsers,
    ...(typeof obj.legacyImportCompletedAt === 'number' &&
    Number.isFinite(obj.legacyImportCompletedAt)
      ? { legacyImportCompletedAt: Math.trunc(obj.legacyImportCompletedAt) }
      : {}),
  };
}

export function evidenceExistsInUserTranscript(
  evidence: string,
  userTranscript: string
): boolean {
  const normalizedEvidence = normalizeWhitespace(evidence).normalize('NFKC');
  const normalizedTranscript =
    normalizeWhitespace(userTranscript).normalize('NFKC');
  if (!normalizedEvidence || !normalizedTranscript) return false;
  if (normalizedTranscript.includes(normalizedEvidence)) return true;
  const significant = normalizedEvidence.replace(/[。、「」！？!?,.]/g, '');
  return significant.length >= 8 && normalizedTranscript.includes(significant);
}

export function normalizeCandidate(
  raw: unknown
): (Omit<MemoryCandidate, 'memoryKey'> & { memoryKey: string }) | null {
  if (raw == null || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const scope = VALID_SCOPES.has(obj.scope as MemoryScope)
    ? (obj.scope as MemoryScope)
    : 'user';
  const kind = VALID_KINDS.has(obj.kind as MemoryKind)
    ? (obj.kind as MemoryKind)
    : null;
  const content = sanitizeMemoryContent(obj.content);
  const evidence =
    typeof obj.evidence === 'string' ? normalizeWhitespace(obj.evidence) : '';
  if (!kind || !content || !evidence) return null;
  const memoryKey = normalizeMemoryKey(
    obj.memoryKey ?? obj.key,
    content.slice(0, 40)
  );
  if (!memoryKey) return null;
  const tags = normalizeTags(obj.tags);
  return {
    scope,
    kind,
    content,
    memoryKey,
    tags,
    importance: clampImportance(obj.importance),
    confidence: clampConfidence(obj.confidence),
    evidence,
    ...(typeof obj.expiresAt === 'number' && Number.isFinite(obj.expiresAt)
      ? { expiresAt: Math.trunc(obj.expiresAt) }
      : {}),
  };
}

export function tokenizeForRetrieval(text: string): Set<string> {
  const normalized = normalizeWhitespace(text).normalize('NFKC').toLowerCase();
  const tokens = new Set<string>();

  for (const match of normalized.matchAll(/[a-z0-9_]{2,}/gu)) {
    tokens.add(match[0]);
  }
  for (const match of normalized.matchAll(/[\p{Script=Katakana}ー]{2,}/gu)) {
    tokens.add(match[0]);
  }
  for (const match of normalized.matchAll(/\p{Script=Han}{2,}/gu)) {
    tokens.add(match[0]);
  }
  // ひらがなだけの語は助詞・補助動詞の誤命中が多いので長いものだけ残す
  for (const match of normalized.matchAll(/\p{Script=Hiragana}{4,}/gu)) {
    tokens.add(match[0]);
  }

  // Misskey圏で頻出する略称だけは retrieval 用に展開する
  if (normalized.includes('アドカレ')) {
    tokens.add('advent');
    tokens.add('adventar');
    tokens.add('calendar');
  }
  return tokens;
}
