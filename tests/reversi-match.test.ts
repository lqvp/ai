import { type ChildProcess, fork } from 'child_process';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../src/misskey/types.js';
import ReversiModule from '../src/modules/reversi/index.js';
import type { ReversiGame } from '../src/modules/reversi/types.js';

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('child_process')>();
  return { ...actual, fork: vi.fn() };
});

const forkMock = vi.mocked(fork);

type FakeChannel = {
  send: ReturnType<typeof vi.fn>;
  addListener: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
};

type Harness = {
  ai: {
    api: (endpoint: string, data: { userId: string }) => Promise<unknown>;
    account: User;
    lookupFriend: () => null;
    connection: { connectToChannel: () => FakeChannel };
    log: (message: string) => void;
  };
  matchReversi: (userId: string) => void;
  onReversiGameStart: (game: ReversiGame) => void;
};

function createHarness(response: unknown) {
  const instance = new ReversiModule() as unknown as Harness;
  const channel: FakeChannel = {
    send: vi.fn(),
    addListener: vi.fn(),
    dispose: vi.fn(),
  };
  const api = vi.fn(async () => response);
  instance.ai = {
    api,
    account: { id: 'bot-1' } as User,
    lookupFriend: vi.fn(() => null),
    connection: {
      connectToChannel: vi.fn(() => channel),
    },
    log: vi.fn(),
  };
  return { instance, api, channel };
}

function fakeChildProcess(): ChildProcess {
  return {
    once: vi.fn(),
    on: vi.fn(),
    send: vi.fn(),
    kill: vi.fn(),
  } as unknown as ChildProcess;
}

function createGame(): ReversiGame {
  const user = { id: 'user-1' } as User;
  return {
    id: 'game-1',
    user1Id: 'user-1',
    user2Id: 'bot-1',
    user1: user,
    user2: { id: 'bot-1' } as User,
    map: [],
  };
}

async function flushPromises(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe('reversi matchReversi', () => {
  beforeEach(() => {
    forkMock.mockReset();
    forkMock.mockReturnValue(fakeChildProcess());
  });

  it('joins an existing game returned by reversi/match', async () => {
    const game = createGame();
    const { instance, api } = createHarness(game);

    instance.matchReversi('user-1');
    await flushPromises();

    expect(api).toHaveBeenCalledWith('reversi/match', { userId: 'user-1' });
    expect(forkMock).toHaveBeenCalledTimes(1);
  });

  it('waits for matched when reversi/match creates a new invitation', async () => {
    const { instance } = createHarness('');

    instance.matchReversi('user-1');
    await flushPromises();

    expect(instance.ai.api).toHaveBeenCalledWith('reversi/match', {
      userId: 'user-1',
    });
    expect(forkMock).not.toHaveBeenCalled();
  });

  it('does not start the same waiting game twice', () => {
    const game = createGame();
    const { instance } = createHarness(null);

    instance.onReversiGameStart(game);
    instance.onReversiGameStart(game);

    expect(forkMock).toHaveBeenCalledTimes(1);
  });
});
