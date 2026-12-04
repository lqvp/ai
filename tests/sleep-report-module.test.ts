import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import SleepReportModule from '../src/modules/sleep-report/index.js';
import serifs from '../src/serifs.js';
import { createFakeAi, installModule } from './module-harness.js';

const NOW = new Date('2026-06-01T12:00:00Z').getTime();
const MINUTE = 60 * 1000;

function installAfterSleeping(ms: number) {
  const fake = createFakeAi();
  fake.ai.lastSleepedAt = NOW - ms;
  installModule(new SleepReportModule(), fake.ai);
  return fake.ai;
}

describe('SleepReportModule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reports the rounded number of hours after a long sleep', () => {
    const ai = installAfterSleeping(150 * MINUTE);

    expect(ai.post).toHaveBeenCalledWith({
      text: serifs.sleepReport.report(3),
    });
  });

  it('reports a nap for downtime under an hour', () => {
    const ai = installAfterSleeping(30 * MINUTE);

    expect(ai.post).toHaveBeenCalledWith({
      text: serifs.sleepReport.reportUtatane,
    });
  });

  it('stays quiet after a quick restart', () => {
    const ai = installAfterSleeping(5 * MINUTE);

    expect(ai.post).not.toHaveBeenCalled();
  });
});
