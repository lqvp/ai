import loki from 'lokijs';
import { describe, expect, it } from 'vitest';
import { initConfig, resolveConfig } from '../src/config/index.js';
import KeywordModule from '../src/modules/keyword/index.js';

type Harness = {
  mod: InstanceType<typeof KeywordModule>;
  posts: { text?: string | null }[];
  keywords: loki.Collection<{ keyword: string; learnedAt: number }>;
  recall: () => Promise<void>;
  moduleData: { data: Record<string, unknown> };
};

function createHarness(): Harness {
  initConfig(
    resolveConfig({
      host: 'https://example.com/',
      i: 'token',
      keywordEnabled: true,
    })
  );

  const db = new loki(`test-keyword-recall-${Math.random()}`);
  const keywords = db.addCollection<{ keyword: string; learnedAt: number }>(
    '_keyword_learnedKeywords',
    { indices: ['keyword'] }
  );
  const posts: { text?: string | null }[] = [];
  const moduleData: { module: string; data: Record<string, unknown> } = {
    module: 'keyword',
    data: {},
  };

  const mod = new KeywordModule();
  const ai = {
    getCollection: () => keywords,
    repos: {
      moduleData: {
        ensure: () => moduleData,
        save: () => undefined,
      },
    },
    post: (param: { text?: string | null }) => {
      posts.push(param);
      return Promise.resolve({ id: 'note1' });
    },
    log: () => undefined,
  };
  (mod as unknown as { init(ai: unknown): void }).init(ai);
  mod.install();

  return {
    mod,
    posts,
    keywords,
    moduleData,
    recall: () => (mod as unknown as { recall(): Promise<void> }).recall(),
  };
}

describe('keyword recall', () => {
  it('posts a random learned keyword and records lastRecallAt', async () => {
    const h = createHarness();
    h.keywords.insert({ keyword: '藍', learnedAt: Date.now() });

    await h.recall();

    expect(h.posts).toHaveLength(1);
    expect(h.posts[0].text).toContain('藍');
    expect(h.moduleData.data.lastRecallAt).toBeTypeOf('number');
  });

  it('does not post again within 24 hours', async () => {
    const h = createHarness();
    h.keywords.insert({ keyword: '藍', learnedAt: Date.now() });

    await h.recall();
    await h.recall();

    expect(h.posts).toHaveLength(1);
  });

  it('posts nothing when no keywords are learned', async () => {
    const h = createHarness();

    await h.recall();

    expect(h.posts).toHaveLength(0);
    expect(h.moduleData.data.lastRecallAt).toBeUndefined();
  });

  it('does not update lastRecallAt when posting fails', async () => {
    const h = createHarness();
    h.keywords.insert({ keyword: '藍', learnedAt: Date.now() });
    const ai = (h.mod as unknown as { ai: { post: unknown } }).ai;
    ai.post = () => Promise.reject(new Error('boom'));

    await h.recall();

    expect(h.moduleData.data.lastRecallAt).toBeUndefined();
  });
});
