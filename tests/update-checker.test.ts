import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Ai from '../src/ai.js';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';
import UpdateCheckerModule from '../src/modules/update-checker/index.js';

vi.mock('got', () => ({ default: vi.fn() }));

import got from 'got';

const MAX_TIMER_DELAY_MS = 2_147_483_647;

function createModule(
  intervalMinutes = 60,
  data: Record<string, unknown> = {},
  repository = 'lqvp/ai'
) {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com',
      i: 'test-token',
      master: 'master',
      updateChecker: {
        enabled: true,
        repository,
        intervalMinutes,
      },
    })
  );

  const doc = {
    module: 'update-checker',
    data: structuredClone(data),
  };
  const post = vi.fn(async () => ({ id: 'note-1' }));
  const mod = new UpdateCheckerModule();
  mod.init({
    post,
    log: () => {},
    repos: {
      moduleData: {
        ensure: () => doc,
        save: vi.fn(),
      },
    },
  } as unknown as Ai);

  return { mod, doc, post };
}

describe('update-checker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it('runs the initial and 1-minute interval checks without duplication', async () => {
    const { mod } = createModule(1);
    const check = vi
      .spyOn(mod as unknown as { check: () => Promise<void> }, 'check')
      .mockResolvedValue(undefined);

    mod.install();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(59_999);
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('splits intervals beyond the Node.js timer limit', async () => {
    const { mod } = createModule(30 * 24 * 60);
    const check = vi
      .spyOn(mod as unknown as { check: () => Promise<void> }, 'check')
      .mockResolvedValue(undefined);

    mod.install();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(MAX_TIMER_DELAY_MS);
    expect(check).toHaveBeenCalledTimes(1);

    const remaining = 30 * 24 * 60 * 60 * 1000 - MAX_TIMER_DELAY_MS;
    await vi.advanceTimersByTimeAsync(remaining - 1);
    expect(check).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it('notifies the same release only once', async () => {
    const gotMock = got as unknown as ReturnType<typeof vi.fn>;
    gotMock.mockReturnValue({
      json: async () => ({
        tag_name: 'v99.0.0',
        html_url: 'https://example.com/release',
      }),
    });
    const { mod, post, doc } = createModule();

    const check = (mod as unknown as { check: () => Promise<void> }).check;
    await check();
    await check();

    expect(post).toHaveBeenCalledTimes(1);
    expect(doc.data.notifiedRelease).toBe('lqvp/ai@99.0.0');
  });

  it('treats repository names case-insensitively for notification state', async () => {
    const gotMock = got as unknown as ReturnType<typeof vi.fn>;
    gotMock.mockReturnValue({
      json: async () => ({
        tag_name: 'v99.0.0',
        html_url: 'https://example.com/release',
      }),
    });
    const { mod, post } = createModule(
      60,
      { notifiedRelease: 'lqvp/ai@99.0.0' },
      'LQVP/AI'
    );

    await (mod as unknown as { check: () => Promise<void> }).check();

    expect(post).not.toHaveBeenCalled();
  });

  it('notifies the same version again when the repository changes', async () => {
    const gotMock = got as unknown as ReturnType<typeof vi.fn>;
    gotMock.mockReturnValue({
      json: async () => ({
        tag_name: 'v99.0.0',
        html_url: 'https://example.com/release',
      }),
    });
    const { mod, post, doc } = createModule(60, {
      notifiedRelease: 'other/repo@99.0.0',
    });

    await (mod as unknown as { check: () => Promise<void> }).check();

    expect(post).toHaveBeenCalledTimes(1);
    expect(doc.data.notifiedRelease).toBe('lqvp/ai@99.0.0');
  });
});
