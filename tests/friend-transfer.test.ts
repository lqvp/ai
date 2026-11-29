import { describe, expect, it } from 'vitest';
import type 藍 from '../src/ai.js';
import Friend, { type FriendDoc } from '../src/friend.js';

describe('Friend.transferMemory', () => {
  it('deep-copies per-module data instead of sharing the source object', () => {
    const src: FriendDoc = {
      userId: 'source-user',
      user: { id: 'source-user' } as FriendDoc['user'],
      name: 'source',
      love: 10,
      married: true,
      transferCode: 'transfer-code',
      perModulesData: {
        reversi: { lastPlayedAt: '2026-01-01' },
      },
    };
    const dst: FriendDoc = {
      userId: 'destination-user',
      user: { id: 'destination-user' } as FriendDoc['user'],
      transferCode: 'destination-code',
    };

    const ai = {
      repos: {
        friends: {
          findByTransferCode: (code: string) =>
            code === 'transfer-code' ? src : null,
          save: () => undefined,
          upsert: () => dst,
        },
      },
    } as unknown as 藍;

    const friend = new Friend(ai, { doc: dst });
    expect(friend.transferMemory('transfer-code')).toBe(true);

    expect(dst.perModulesData).toEqual(src.perModulesData);
    expect(dst.perModulesData).not.toBe(src.perModulesData);

    dst.perModulesData.reversi.lastPlayedAt = '2026-01-02';
    expect(src.perModulesData.reversi.lastPlayedAt).toBe('2026-01-01');
    expect(src.transferCode).toBeUndefined();
    expect(dst.transferCode).toBeUndefined();
  });
});
