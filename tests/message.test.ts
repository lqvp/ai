import { describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import Message from '../src/message.js';
import type { Note, User } from '../src/misskey/types.js';
import {
  extractLeadingMentions,
  hasLeadingMentionOf,
} from '../src/utils/mentions.js';
import { resolveTestConfig } from './test-config.js';

initConfig(
  resolveTestConfig({
    host: 'https://misskey.vip',
    i: 'token',
    master: 'master',
  })
);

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

describe('leading mention parsing', () => {
  it('先頭の連続したメンション群と本文を分離する', () => {
    expect(extractLeadingMentions('@me @ai hello')).toEqual({
      mentions: [
        { username: 'me', host: null },
        { username: 'ai', host: null },
      ],
      body: 'hello',
    });
    expect(extractLeadingMentions('@ai').body).toBe('');
    expect(extractLeadingMentions('@ai ').body).toBe('');
    expect(extractLeadingMentions('@aihello').mentions).toEqual([
      { username: 'aihello', host: null },
    ]);
    expect(extractLeadingMentions('hello @ai').mentions).toHaveLength(0);
  });

  it('先頭メンション群内だけbotメンションを判定する', () => {
    expect(hasLeadingMentionOf('@me @ai hello', 'ai', 'misskey.vip')).toBe(
      true
    );
    expect(
      hasLeadingMentionOf('@me @ai@misskey.vip hello', 'ai', 'misskey.vip')
    ).toBe(true);
    expect(hasLeadingMentionOf('hello @ai', 'ai', 'misskey.vip')).toBe(false);
    expect(hasLeadingMentionOf('@aihello', 'ai', 'misskey.vip')).toBe(false);
    expect(hasLeadingMentionOf('@ai, hello', 'ai', 'misskey.vip')).toBe(true);
    expect(
      hasLeadingMentionOf('@ai@example.com hello', 'ai', 'misskey.vip')
    ).toBe(false);
  });

  it('Message.extractedTextは先頭メンション群を取り除く', () => {
    const user = makeUser('user-extract');
    const { ai } = makeAi(user);
    const note = {
      id: 'note-extract',
      userId: user.id,
      user,
      text: '@me @bot hello',
      replyId: null,
      renoteId: null,
      visibility: 'public',
    } as Note;

    expect(new Message(ai as never, note, false).extractedText).toBe(
      '@me hello'
    );

    note.text = '@bot';
    expect(new Message(ai as never, note, false).extractedText).toBe('');

    const chatMessage = {
      id: 'chat-extract',
      fromUser: user,
      fromUserId: user.id,
      text: '@alice の投稿について教えて',
    };
    expect(new Message(ai as never, chatMessage, true).extractedText).toBe(
      '@alice の投稿について教えて'
    );

    chatMessage.text = '@bot aichat終了';
    expect(new Message(ai as never, chatMessage, true).extractedText).toBe(
      'aichat終了'
    );

    chatMessage.text = '@alice\n@bob\n一覧です';
    expect(new Message(ai as never, chatMessage, true).extractedText).toBe(
      '@alice\n@bob\n一覧です'
    );

    chatMessage.text = '@alice\n@bot\n一覧です';
    expect(new Message(ai as never, chatMessage, true).extractedText).toBe(
      '@alice\n一覧です'
    );
  });
});
