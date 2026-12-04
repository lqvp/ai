import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import WelcomeModule from '../src/modules/welcome/index.js';
import { createFakeAi, installModule } from './module-harness.js';

function setup() {
  const fake = createFakeAi();
  const timeline = Object.assign(new EventEmitter(), { dispose: vi.fn() });
  const useSharedConnection = vi.fn(() => timeline);
  const reactForce = vi.fn(async () => undefined);
  Object.assign(fake.ai, {
    connection: { useSharedConnection },
    reactions: { reactForce },
  });
  const { module } = installModule(new WelcomeModule(), fake.ai);
  return { ...fake, module, timeline, useSharedConnection, reactForce };
}

describe('WelcomeModule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renotes and congratulates a first local note after short delays', async () => {
    const { ai, timeline, useSharedConnection, reactForce, module } = setup();
    expect(useSharedConnection).toHaveBeenCalledWith('localTimeline');

    timeline.emit('note', { id: 'first-note', isFirstNote: true });

    await vi.advanceTimersByTimeAsync(2_999);
    expect(ai.api).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(ai.api).toHaveBeenCalledWith('notes/create', {
      renoteId: 'first-note',
    });
    expect(reactForce).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1_999);
    expect(reactForce).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(reactForce).toHaveBeenCalledWith('first-note', 'congrats');

    module.dispose();
  });

  it('ignores ordinary timeline notes', async () => {
    const { ai, timeline, reactForce, module } = setup();

    timeline.emit('note', { id: 'regular-note' });
    await vi.advanceTimersByTimeAsync(10_000);

    expect(ai.api).not.toHaveBeenCalled();
    expect(reactForce).not.toHaveBeenCalled();

    module.dispose();
  });

  it('closes the timeline and cancels pending welcomes on dispose', async () => {
    const { ai, timeline, reactForce, module } = setup();

    timeline.emit('note', { id: 'first-note', isFirstNote: true });
    module.dispose();
    await vi.advanceTimersByTimeAsync(10_000);

    expect(timeline.dispose).toHaveBeenCalledTimes(1);
    expect(ai.api).not.toHaveBeenCalled();
    expect(reactForce).not.toHaveBeenCalled();
  });
});
