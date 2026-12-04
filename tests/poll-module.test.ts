import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import PollModule from '../src/modules/poll/index.js';
import {
  createFakeAi,
  createFakeMessage,
  flushPromises,
  installModule,
} from './module-harness.js';
import { resolveTestConfig } from './test-config.js';

const POLL_DURATION = 1000 * 60 * 15;

function configure(pollEnable: boolean | undefined) {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com',
      i: 'token',
      master: 'admin',
      pollEnable,
    })
  );
}

function setup() {
  const fake = createFakeAi();
  const { module, hooks } = installModule(new PollModule(), fake.ai);
  return { ...fake, module, hooks };
}

function pollNote(choices: { text: string; votes: number }[]) {
  return { id: 'poll-note', poll: { choices } };
}

describe('PollModule', () => {
  beforeEach(() => {
    configure(true);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('stays disabled unless the poll feature is explicitly enabled', () => {
    configure(undefined);
    const { module, hooks } = setup();

    expect(module.getInstallState()).toBe('disabled');
    expect(hooks).toEqual({});
  });

  it('only accepts /poll from the local master', async () => {
    const { ai, hooks } = setup();
    const cases = [
      createFakeMessage(ai, { text: '/poll', username: 'someone' }),
      createFakeMessage(ai, {
        text: '/poll',
        username: 'admin',
        host: 'remote.example',
      }),
      createFakeMessage(ai, { text: 'poll please', username: 'admin' }),
    ];

    for (const { asMessage } of cases) {
      await expect(hooks.mentionHook!(asMessage)).resolves.toBe(false);
    }
    expect(ai.post).not.toHaveBeenCalled();
  });

  it('posts a four-choice poll for the master and schedules the tally', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0);
    const { ai, module, hooks } = setup();
    const { asMessage } = createFakeMessage(ai, {
      text: '/poll',
      username: 'admin',
    });

    await expect(hooks.mentionHook!(asMessage)).resolves.toBe(true);
    await flushPromises();

    expect(ai.post).toHaveBeenCalledTimes(1);
    const param = ai.post.mock.calls[0][0] as {
      text: string;
      poll: { choices: string[]; expiredAfter: number; multiple: boolean };
    };
    expect(param.text).toBe('みなさんは、どれがいちばん珍しいと思いますか？');
    expect(param.poll.choices).toHaveLength(4);
    expect(param.poll).toMatchObject({
      expiredAfter: POLL_DURATION,
      multiple: false,
    });
    expect(ai.setTimeoutWithPersistence).toHaveBeenCalledWith(
      module,
      POLL_DURATION + 3000,
      { title: '珍しそうなもの', noteId: 'posted-1' }
    );
  });

  it('rolls for a random poll every hour', async () => {
    vi.useFakeTimers();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const { ai, module } = setup();

    await vi.advanceTimersByTimeAsync(1000 * 60 * 60);
    expect(ai.post).not.toHaveBeenCalled();

    random.mockReturnValue(0.05);
    await vi.advanceTimersByTimeAsync(1000 * 60 * 60);
    expect(ai.post).toHaveBeenCalledTimes(1);

    module.dispose();
    await vi.advanceTimersByTimeAsync(1000 * 60 * 60);
    expect(ai.post).toHaveBeenCalledTimes(1);
  });

  describe('timeoutCallback', () => {
    it('announces a single winner', async () => {
      const { ai, hooks } = setup();
      ai.api.mockResolvedValueOnce(
        pollNote([
          { text: 'りんご', votes: 1 },
          { text: 'みかん', votes: 3 },
          { text: 'ぶどう', votes: 2 },
        ])
      );

      await hooks.timeoutCallback!({ title: '果物', noteId: 'poll-note' });

      expect(ai.api).toHaveBeenCalledWith('notes/show', {
        noteId: 'poll-note',
      });
      expect(ai.post).toHaveBeenCalledWith({
        cw: '果物アンケートの結果発表です！',
        text: '結果は3票の「みかん」でした！',
        renoteId: 'poll-note',
      });
    });

    it('lists every tied winner', async () => {
      const { ai, hooks } = setup();
      ai.api.mockResolvedValueOnce(
        pollNote([
          { text: 'りんご', votes: 2 },
          { text: 'みかん', votes: 1 },
          { text: 'ぶどう', votes: 2 },
        ])
      );

      await hooks.timeoutCallback!({ title: '果物', noteId: 'poll-note' });

      expect(ai.post).toHaveBeenCalledWith(
        expect.objectContaining({
          text: '結果は2票の「りんご」と「ぶどう」でした！',
        })
      );
    });

    it('reports when nobody voted', async () => {
      const { ai, hooks } = setup();
      ai.api.mockResolvedValueOnce(
        pollNote([
          { text: 'りんご', votes: 0 },
          { text: 'みかん', votes: 0 },
        ])
      );

      await hooks.timeoutCallback!({ title: '果物', noteId: 'poll-note' });

      expect(ai.post).toHaveBeenCalledWith({
        text: '投票はありませんでした',
        renoteId: 'poll-note',
      });
    });

    it.each([
      ['the note cannot be fetched', () => Promise.reject(new Error('gone'))],
      ['the note has no poll', () => Promise.resolve({ id: 'poll-note' })],
    ])('logs and skips posting when %s', async (_label, response) => {
      const { ai, hooks } = setup();
      ai.api.mockImplementationOnce(response);

      await hooks.timeoutCallback!({ title: '果物', noteId: 'poll-note' });

      expect(ai.post).not.toHaveBeenCalled();
      expect(ai.log).toHaveBeenCalledWith(expect.stringContaining('[poll]'));
    });
  });
});
