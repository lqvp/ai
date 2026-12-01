import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  buildKeywordCompositionPrompt,
  maybePostKeywordComposition,
  type KeywordCompositionDeps,
} from '../src/modules/aichat/keyword-composition.js';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';

function createDeps(overrides: Partial<KeywordCompositionDeps> = {}) {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com/',
      i: 'token',
      aiProvider: { openai: { apiKey: 'key' } },
    } as never)
  );
  const posts: { text: string }[] = [];
  const generated: { prompt: string; playbookText?: string }[] = [];
  let lastDate: string | undefined;
  let lastCompositionAt: number | undefined;
  let scheduledAt: number | undefined;
  const deps: KeywordCompositionDeps = {
    log: () => undefined,
    genText: (aiChat) => {
      generated.push({
        prompt: aiChat.question,
        playbookText: aiChat.playbookText,
      });
      return Promise.resolve('藍と寿司を覚えたので両方使ってみます！');
    },
    post: (options) => {
      posts.push(options);
      return Promise.resolve({});
    },
    getKeywordsSince: () => ['藍', '寿司'],
    getLastCompositionDate: () => lastDate,
    setLastCompositionDate: (d) => {
      lastDate = d;
    },
    getLastCompositionAt: () => lastCompositionAt,
    setLastCompositionAt: (ms) => {
      lastCompositionAt = ms;
    },
    getScheduledCompositionAt: () => scheduledAt,
    setScheduledCompositionAt: (ms) => {
      scheduledAt = ms;
    },
    random: () => 0.5,
    ...overrides,
  };
  return {
    deps,
    posts,
    generated,
    getLastDate: () => lastDate,
    getLastCompositionAt: () => lastCompositionAt,
    getScheduledAt: () => scheduledAt,
  };
}

describe('keyword composition', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('posts once after the randomized time for the day', async () => {
    vi.useFakeTimers();
    // 2026-11-30 12:00 JST = 03:00 UTC。random=0.5 の投稿予定は正午JST。
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
    expect(h.generated[0].prompt).toContain('藍');
    expect(h.generated[0].prompt).toContain('寿司');
    expect(h.getScheduledAt()).toBe(new Date('2026-12-01T03:00:00Z').getTime());
  });

  it('passes injected task template and PLAYBOOK to generation', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps({
      buildPrompt: async () => 'CUSTOM_TASK {{keywords}}',
      buildPlaybookText: async () => 'CUSTOM_PLAYBOOK',
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.generated[0].prompt).toBe('CUSTOM_TASK {{keywords}}');
    expect(h.generated[0].playbookText).toBe('CUSTOM_PLAYBOOK');
  });

  it('does nothing before the randomized time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T02:59:00Z')); // 11:59 JST
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    expect(h.generated).toHaveLength(0);
    expect(h.getLastDate()).toBeUndefined();
  });

  it('does not run twice on the same day', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps();

    await maybePostKeywordComposition(h.deps);
    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
  });

  it('runs an overdue schedule after midnight instead of discarding it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T15:05:00Z')); // 2026-12-01 00:05 JST
    let scheduledAt = new Date('2026-11-30T14:59:00Z').getTime(); // 23:59 JST
    const h = createDeps({
      getScheduledCompositionAt: () => scheduledAt,
      setScheduledCompositionAt: (ms) => {
        scheduledAt = ms;
      },
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
    expect(h.getLastDate()).toBe('2026-12-01');
    expect(scheduledAt).toBe(new Date('2026-12-02T03:00:00Z').getTime());
  });

  it('posts nothing and still marks done when no keywords learned', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps({ getKeywordsSince: () => [] });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
    expect(h.generated).toHaveLength(0);
    expect(h.getLastDate()).toBe('2026-11-30');
  });

  it('does not post when generation returns an error object', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps({
      genText: () => Promise.resolve({ error: true as const, errorCode: 500 }),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(0);
  });

  it('posts even when the generated text uses only some keywords', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps({
      genText: () =>
        Promise.resolve(
          '今日覚えた「藍」を使ってみました！藍って響きが好きです'
        ),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
  });

  it('does not reject a confused post that uses none of the keywords verbatim', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const h = createDeps({
      genText: () =>
        Promise.resolve(
          '変な言葉を覚えたのですが、使い方がよくわからなくて...'
        ),
    });

    await maybePostKeywordComposition(h.deps);

    expect(h.posts).toHaveLength(1);
  });

  it('collects keywords since the previous composition watermark', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-30T03:00:00Z'));
    const sinceValues: number[] = [];
    const previous = Date.now() - 3 * 60 * 60 * 1000;
    const h = createDeps({
      getLastCompositionAt: () => previous,
      getKeywordsSince: (since) => {
        sinceValues.push(since);
        return ['藍'];
      },
    });

    await maybePostKeywordComposition(h.deps);

    expect(sinceValues).toEqual([previous]);
    expect(h.getLastCompositionAt()).toBe(Date.now());
  });

  it('prompt allows keyword selection, explicit picked words, and confusion', () => {
    const prompt = buildKeywordCompositionPrompt(['a', 'b']);
    expect(prompt).toContain('「a」');
    expect(prompt).toContain('「b」');
    expect(prompt).toContain('自然に入れられるものだけ');
    expect(prompt).toContain('選んだ単語を明示');
    expect(prompt).toContain('使い方がよくわからなくて');
    expect(prompt).not.toContain('【すべて】');
  });
});
