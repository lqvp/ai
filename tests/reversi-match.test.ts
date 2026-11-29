import { describe, expect, it, vi } from 'vitest';
import type { User } from '../src/misskey/types.js';
import ReversiModule from '../src/modules/reversi/index.js';
import type { ReversiGame } from '../src/modules/reversi/types.js';

type Harness = {
  ai: {
    api: (endpoint: string, data: { userId: string }) => Promise<unknown>;
  };
  log: (message: string) => void;
  matchReversi: (userId: string) => void;
  onReversiGameStart: (game: ReversiGame) => void;
};

function createHarness(game: ReversiGame | null) {
  const instance = Object.create(ReversiModule.prototype) as Harness;
  const api = vi.fn(async () => game);
  const start = vi.fn();
  instance.ai = { api };
  instance.log = vi.fn();
  instance.onReversiGameStart = start;
  return { instance, api, start };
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

describe('reversi matchReversi', () => {
  it('joins an existing game returned by reversi/match', async () => {
    const game = createGame();
    const { instance, api, start } = createHarness(game);

    instance.matchReversi('user-1');

    await vi.waitFor(() => expect(start).toHaveBeenCalledWith(game));
    expect(api).toHaveBeenCalledWith('reversi/match', { userId: 'user-1' });
  });

  it('waits for matched when reversi/match creates a new invitation', async () => {
    const { instance, start } = createHarness(null);

    instance.matchReversi('user-1');

    await vi.waitFor(() =>
      expect(instance.ai.api).toHaveBeenCalledWith('reversi/match', {
        userId: 'user-1',
      })
    );
    expect(start).not.toHaveBeenCalled();
  });
});
