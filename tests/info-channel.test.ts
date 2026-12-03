import { describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import type Message from '../src/message.js';
import InfoModule from '../src/modules/info/index.js';
import { resolveTestConfig } from './test-config.js';

function setup() {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com',
      i: 'token',
      master: 'admin',
    })
  );

  const post = vi.fn().mockResolvedValue({});
  const module = new InfoModule();
  (module as any).ai = {
    account: { name: 'ツナ' },
    modules: [],
    getDatabaseStats: () => ({ collections: 1, documents: 2, size: 3 }),
    post,
  };

  return { module, post };
}

function masterMessage(channelId: string | null) {
  return {
    extractedText: '/info',
    user: { username: 'admin', host: null },
    userId: 'admin-id',
    isChat: false,
    channelId,
    reply: vi.fn(),
  } as unknown as Message & { reply: ReturnType<typeof vi.fn> };
}

describe('info master reply visibility', () => {
  it('チャンネル内では診断を指定公開ノートへ送り、公開返信には出さない', async () => {
    const { module, post } = setup();
    const msg = masterMessage('channel-1');

    const result = await (module as any).mentionHook(msg);

    expect(result).toEqual({ reaction: '💾' });
    expect(post).toHaveBeenCalledWith({
      text: expect.stringContaining('ステータス'),
      visibility: 'specified',
      visibleUserIds: ['admin-id'],
    });
    expect(post.mock.calls[0][0].text).toMatch(/^@admin\n/);
    expect(msg.reply).toHaveBeenCalledWith(
      '詳細な診断情報は指定公開ノートで送信しました。'
    );
    expect(msg.reply).not.toHaveBeenCalledWith(
      expect.stringContaining('ステータス'),
      expect.anything()
    );
  });

  it('チャンネル外では診断を指定公開で返す', async () => {
    const { module, post } = setup();
    const msg = masterMessage(null);

    await (module as any).mentionHook(msg);

    expect(post).not.toHaveBeenCalled();
    expect(msg.reply).toHaveBeenCalledWith(
      expect.stringContaining('ステータス'),
      {
        visibility: 'specified',
        visibleUserIds: ['admin-id'],
      }
    );
  });
});
