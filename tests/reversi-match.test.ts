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

type StreamMessage = {
  type: string;
  body: { key?: string; value?: unknown; [key: string]: unknown };
};

type FakeChannel = {
  send: ReturnType<typeof vi.fn>;
  addListener: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  emit: (message: StreamMessage) => void;
};

type FriendStub = {
  doc: { reversiStrength: number | null };
  updateReversiStrength: ReturnType<typeof vi.fn>;
};

type Harness = {
  ai: {
    api: (endpoint: string, data: { userId: string }) => Promise<unknown>;
    account: User;
    lookupFriend: () => FriendStub;
    connection: { connectToChannel: () => FakeChannel };
    log: (message: string) => void;
  };
  matchReversi: (userId: string) => void;
  onReversiGameStart: (game: ReversiGame) => void;
};

function createHarness(response: unknown) {
  const instance = new ReversiModule() as unknown as Harness;
  let streamListener: ((message: StreamMessage) => void) | undefined;
  const channel: FakeChannel = {
    send: vi.fn(),
    addListener: vi.fn(
      (_: string, listener: (message: StreamMessage) => void) => {
        streamListener = listener;
      }
    ),
    dispose: vi.fn(),
    emit: (message: StreamMessage) => streamListener?.(message),
  };
  const api = vi.fn(async () => response);
  const friend: FriendStub = {
    doc: { reversiStrength: null },
    updateReversiStrength: vi.fn(),
  };
  friend.updateReversiStrength.mockImplementation((value: number | null) => {
    friend.doc.reversiStrength = value;
  });
  instance.ai = {
    api,
    account: { id: 'bot-1' } as User,
    lookupFriend: vi.fn(() => friend),
    connection: {
      connectToChannel: vi.fn(() => channel),
    },
    log: vi.fn(),
  };
  return { instance, api, channel, friend };
}

function fakeChildProcess() {
  const exitHandlers: Array<() => void> = [];
  const sendMock = vi.fn();
  const child = {
    once: vi.fn((event: string, callback: () => void) => {
      if (event === 'exit') exitHandlers.push(callback);
    }),
    on: vi.fn(),
    send: sendMock,
    kill: vi.fn(),
  } as unknown as ChildProcess;
  return {
    child,
    sendMock,
    emitExit: () => {
      for (const handler of exitHandlers) handler();
    },
  };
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
    forkMock.mockImplementation(() => fakeChildProcess().child);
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

  it('applies a pending settai strength to an already waiting game', () => {
    const game = createGame();
    const fake = fakeChildProcess();
    forkMock.mockReturnValue(fake.child);
    const { instance, friend, channel } = createHarness(null);

    instance.onReversiGameStart(game);
    friend.doc.reversiStrength = 0;
    instance.onReversiGameStart(game);

    expect(forkMock).toHaveBeenCalledTimes(1);
    expect(fake.sendMock).toHaveBeenCalledWith({
      type: 'setStrength',
      body: { value: 0 },
    });
    expect(friend.doc.reversiStrength).toBeNull();

    channel.emit({ type: 'started', body: { game } });
    expect(fake.sendMock.mock.calls.map(([message]) => message.type)).toEqual([
      '_init_',
      'setStrength',
      'started',
    ]);
  });

  it('applies pending settai strength even after the game has started', () => {
    const game = createGame();
    const fake = fakeChildProcess();
    forkMock.mockReturnValue(fake.child);
    const { instance, friend, channel } = createHarness(null);

    instance.onReversiGameStart(game);
    channel.emit({ type: 'started', body: { game } });
    friend.doc.reversiStrength = 0;
    instance.onReversiGameStart(game);

    expect(fake.sendMock).toHaveBeenCalledWith({
      type: 'setStrength',
      body: { value: 0 },
    });
    expect(fake.sendMock.mock.calls.map(([message]) => message.type)).toEqual([
      '_init_',
      'started',
      'setStrength',
    ]);
    expect(friend.doc.reversiStrength).toBeNull();
  });

  it('can join the same game again after the backend exits', () => {
    const game = createGame();
    const first = fakeChildProcess();
    forkMock.mockReturnValueOnce(first.child);
    const { instance } = createHarness(null);

    instance.onReversiGameStart(game);
    first.emitExit();
    instance.onReversiGameStart(game);

    expect(forkMock).toHaveBeenCalledTimes(2);
  });
});
