export type MemoryScope = 'user' | 'interaction' | 'bot';

export type MemoryKind =
  | 'fact'
  | 'preference'
  | 'relationship'
  | 'project'
  | 'event'
  | 'episode'
  | 'observation';

export type MemoryStatus = 'active' | 'superseded' | 'archived';

/** public は公開返信にも注入できる。private はDM内でのみ注入する。省略値は安全側で private として扱う。 */
export type MemoryVisibility = 'public' | 'private';

export type MemorySource = {
  extraction:
    | 'legacy_migration'
    | 'affinity_note_migration'
    | 'conversation-extraction'
    | 'bot-action'
    | 'manual-master'
    | 'manual-user';
  noteIds?: string[];
  conversationKey?: string;
  evidence?: string;
};

export type MemoryEntry = {
  id: string;
  schemaVersion: 1;
  scope: MemoryScope;
  userId?: string;
  kind: MemoryKind;
  content: string;
  memoryKey: string;
  tags: string[];
  importance: 1 | 2 | 3 | 4 | 5;
  confidence: number;
  firstSeenAt: number;
  lastConfirmedAt: number;
  createdAt: number;
  updatedAt: number;
  expiresAt?: number;
  status: MemoryStatus;
  visibility?: MemoryVisibility;
  supersededBy?: string;
  archivedAt?: number;
  source: MemorySource;
};

export type UserProfileSummary = {
  userId: string;
  content: string;
  revision: number;
  generatedAt: number;
  sourceEntryIds: string[];
};

export type MemoryExtractionState = {
  historyLength: number;
  updatedAt: number;
};

export type AichatMemoryFile = {
  version: 1;
  updatedAt: number;
  entries: MemoryEntry[];
  profileSummaries: Record<string, UserProfileSummary>;
  extractionStates: Record<string, MemoryExtractionState>;
  memoryOptOutUsers?: Record<string, number>;
  legacyImportCompletedAt?: number;
  botState?: {
    lastObservationTopics?: string[];
    updatedAt?: number;
  };
};

export type MemoryCandidate = {
  scope: MemoryScope;
  kind: MemoryKind;
  content: string;
  memoryKey: string;
  tags: string[];
  importance: 1 | 2 | 3 | 4 | 5;
  confidence: number;
  evidence: string;
  expiresAt?: number;
};

export function createEmptyMemoryFile(): AichatMemoryFile {
  return {
    version: 1,
    updatedAt: 0,
    entries: [],
    profileSummaries: {},
    extractionStates: {},
    memoryOptOutUsers: {},
  };
}
