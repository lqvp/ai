import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import TimeSignalModule from '../src/modules/time-signal/index.js';
import serifs from '../src/serifs.js';
import { createFakeAi, installModule } from './module-harness.js';
import { resolveTestConfig } from './test-config.js';

const DAY = 24 * 60 * 60 * 1000;

function configure(timeSignalEnabled?: boolean) {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com',
      i: 'token',
      timeSignalEnabled,
    })
  );
}

describe('TimeSignalModule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // JST 2026-01-01 23:59:00
    vi.setSystemTime(new Date('2026-01-01T14:59:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('can be disabled by config', async () => {
    configure(false);
    const fake = createFakeAi();
    const { module } = installModule(new TimeSignalModule(), fake.ai);

    await vi.advanceTimersByTimeAsync(DAY);

    expect(module.getInstallState()).toBe('disabled');
    expect(fake.ai.post).not.toHaveBeenCalled();
  });

  it('posts the date change at JST midnight and reschedules for the next day', async () => {
    configure();
    const fake = createFakeAi();
    const { module } = installModule(new TimeSignalModule(), fake.ai);

    await vi.advanceTimersByTimeAsync(59_000);
    expect(fake.ai.post).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fake.ai.post).toHaveBeenCalledTimes(1);
    expect(fake.ai.post).toHaveBeenLastCalledWith({
      text: serifs.timeSignal.changeDate('2026年 1月 2日 (金)', 364, 99.7),
    });

    await vi.advanceTimersByTimeAsync(DAY);
    expect(fake.ai.post).toHaveBeenCalledTimes(2);
    expect(fake.ai.post).toHaveBeenLastCalledWith({
      text: serifs.timeSignal.changeDate('2026年 1月 3日 (土)', 363, 99.5),
    });

    module.dispose();
    await vi.advanceTimersByTimeAsync(DAY);
    expect(fake.ai.post).toHaveBeenCalledTimes(2);
  });
});
