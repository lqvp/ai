import { formatMemoryPromptContext } from './memory-prompt.js';
import { retrieveRelevantMemories } from './memory-retriever.js';
import type { AichatMemoryStore } from './memory-store.js';

export type BuildMemoryContextOptions = {
  userId: string;
  queryText: string;
  maxUserEntries?: number;
  maxObservations?: number;
  includePrivate?: boolean;
  now?: number;
};

export async function buildMemoryPromptContext(
  store: AichatMemoryStore,
  options: BuildMemoryContextOptions
): Promise<string> {
  const file = await store.load();
  const retrieved = retrieveRelevantMemories(file.entries, {
    userId: options.userId,
    queryText: options.queryText,
    now: options.now,
    maxUserEntries: options.maxUserEntries,
    maxObservations: options.maxObservations,
    includePrivate: options.includePrivate,
  });
  return formatMemoryPromptContext({
    profileSummary:
      options.includePrivate === true
        ? (file.profileSummaries[options.userId] ?? null)
        : null,
    userEntries: retrieved.userEntries,
    observations: retrieved.observations,
  });
}
