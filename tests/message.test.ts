import { describe, expect, it, vi } from 'vitest';
import Message from '../src/message.js';
import type { Note, User } from '../src/misskey/types.js';

function makeUser(id: string): User {
  return {
    id,
    username: 'master',
    host: null,
    isBot: false,
  } as User;
}

function makeAi(user: User) {
  const post = vi.fn().mockResolvedValue({ id: 'reply1' });
  const ai = {
    account: { id: 'bot', username: 'bot' },
    repos: {
      friends: {
        upsert: vi.fn((u: User) => ({ userId: u.id, user: u })),
      },
    },
    api: vi.fn().mockResolvedValue(user),
    post,
    log: vi.fn(),
  };
  return { ai, post };
}

describe('Message.reply visibility', () => {
  it('既定では元ノートの公開範囲を引き継ぐ', async () => {
    const user = makeUser('user-default');
    const { ai, post } = makeAi(user);
    const note = {
      id: 'note-default',
      userId: user.id,
      user,
      text: '@bot info',
      replyId: null,
      renoteId: null,
      visibility: 'public',
      visibleUserIds: ['other'],
    } as Note;

    const message = new Message(ai as never, note, false);
    await message.reply('hello', { immediate: true });

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        visibility: 'public',
        visibleUserIds: ['other'],
      })
    );
  });

  it('明示指定したvisibilityとvisibleUserIdsで上書きできる', async () => {
    const user = makeUser('user-override');
    const { ai, post } = makeAi(user);
    const note = {
      id: 'note-override',
      userId: user.id,
      user,
      text: '@bot info',
      replyId: null,
      renoteId: null,
      visibility: 'public',
    } as Note;

    const message = new Message(ai as never, note, false);
    await message.reply('secret', {
      immediate: true,
      visibility: 'specified',
      visibleUserIds: [user.id],
    });

    expect(post).toHaveBeenCalledWith(
      expect.objectContaining({
        visibility: 'specified',
        visibleUserIds: [user.id],
      })
    );
  });
});
