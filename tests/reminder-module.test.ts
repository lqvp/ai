import type loki from 'lokijs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import ReminderModule from '../src/modules/reminder/index.js';
import serifs from '../src/serifs.js';
import {
  createFakeAi,
  createFakeMessage,
  installModule,
  makeFriendDoc,
} from './module-harness.js';
import { resolveTestConfig } from './test-config.js';

const TWELVE_HOURS = 1000 * 60 * 60 * 12;

type Remind = {
  id: string;
  userId: string;
  isChat: boolean;
  thing: string | null;
  quoteId: string | null;
  times: number;
  createdAt: number;
};

function setup() {
  const fake = createFakeAi([
    makeFriendDoc('user-1', {
      name: 'たろう',
      user: { id: 'user-1', username: 'taro', host: null },
    }),
  ]);
  const { module, hooks } = installModule(new ReminderModule(), fake.ai);
  const reminds = fake.db.getCollection<Remind>('reminds');
  return { ...fake, module, hooks, reminds };
}

function seedRemind(
  reminds: loki.Collection<Remind>,
  overrides: Partial<Remind> = {}
) {
  return reminds.insertOne({
    id: 'remind-1',
    userId: 'user-1',
    isChat: false,
    thing: '牛乳',
    quoteId: null,
    times: 0,
    createdAt: 0,
    ...overrides,
  })!;
}

describe('ReminderModule', () => {
  beforeEach(() => {
    initConfig(resolveTestConfig({ host: 'https://example.com', i: 'token' }));
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-06-01T00:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('mentionHook', () => {
    it('ignores mentions that are not reminder commands', async () => {
      const { ai, hooks, reminds } = setup();
      const { asMessage } = createFakeMessage(ai, { text: 'おはよう' });

      await expect(hooks.mentionHook!(asMessage)).resolves.toBe(false);
      expect(reminds.count()).toBe(0);
    });

    it('stores a reminder, subscribes to replies, and schedules a nag', async () => {
      const { ai, module, hooks, reminds } = setup();
      const { asMessage } = createFakeMessage(ai, {
        id: 'note-10',
        text: 'remind 牛乳',
      });

      await expect(hooks.mentionHook!(asMessage)).resolves.toEqual({
        reaction: '🆗',
        immediate: true,
      });

      expect(reminds.find()).toEqual([
        expect.objectContaining({
          id: 'note-10',
          userId: 'user-1',
          isChat: false,
          thing: '牛乳',
          quoteId: null,
          times: 0,
          createdAt: Date.now(),
        }),
      ]);
      expect(ai.subscribeReply).toHaveBeenCalledTimes(1);
      expect(ai.subscribeReply).toHaveBeenCalledWith(
        module,
        'note-10',
        false,
        'note-10',
        { id: 'note-10' }
      );
      expect(ai.setTimeoutWithPersistence).toHaveBeenCalledWith(
        module,
        TWELVE_HOURS,
        { id: 'note-10' }
      );
    });

    it('accepts a quote-only reminder and also watches the quoted note', async () => {
      const { ai, module, hooks, reminds } = setup();
      const { asMessage } = createFakeMessage(ai, {
        id: 'note-11',
        text: 'todo',
        quoteId: 'quoted-1',
      });

      await expect(hooks.mentionHook!(asMessage)).resolves.toMatchObject({
        reaction: '🆗',
      });

      expect(reminds.findOne({ id: 'note-11' })).toMatchObject({
        thing: null,
        quoteId: 'quoted-1',
      });
      expect(ai.subscribeReply).toHaveBeenCalledWith(
        module,
        'note-11',
        false,
        'quoted-1',
        { id: 'note-11' }
      );
    });

    it('subscribes to the chat partner for chat reminders', async () => {
      const { ai, module, hooks } = setup();
      const { asMessage } = createFakeMessage(ai, {
        id: 'chat-1',
        text: 'リマインド 宿題',
        isChat: true,
      });

      await hooks.mentionHook!(asMessage);

      expect(ai.subscribeReply).toHaveBeenCalledWith(
        module,
        'chat-1',
        true,
        'user-1',
        { id: 'chat-1' }
      );
    });

    it.each([
      ['an empty reminder', { text: 'remind' }],
      [
        'a followers-only note',
        { text: 'remind 牛乳', visibility: 'followers' },
      ],
    ])('rejects %s', async (_label, options) => {
      const { ai, hooks, reminds } = setup();
      const { asMessage, reply } = createFakeMessage(ai, options);

      await expect(hooks.mentionHook!(asMessage)).resolves.toEqual({
        reaction: '🆖',
        immediate: true,
      });
      expect(reply).toHaveBeenCalledWith(serifs.reminder.invalid);
      expect(reminds.count()).toBe(0);
      expect(ai.setTimeoutWithPersistence).not.toHaveBeenCalled();
    });

    it('lists only the requesting user reminders, linking quote-only ones', async () => {
      const { ai, hooks, reminds } = setup();
      seedRemind(reminds, { id: 'r1', thing: '牛乳' });
      seedRemind(reminds, { id: 'r2', thing: null, quoteId: 'q1' });
      seedRemind(reminds, { id: 'r3', userId: 'user-2', thing: '他人の用事' });
      const { asMessage, reply } = createFakeMessage(ai, { text: 'todos' });

      await expect(hooks.mentionHook!(asMessage)).resolves.toBe(true);
      expect(reply).toHaveBeenCalledTimes(1);
      const [header, ...items] = String(reply.mock.calls[0][0]).split('\n');
      expect(header).toBe(serifs.reminder.reminds);
      expect(items.sort()).toEqual(
        ['・牛乳', '・[q1](https://example.com/notes/q1)'].sort()
      );
    });
  });

  describe('contextHook', () => {
    it('completes the reminder when its owner reports it done', async () => {
      vi.spyOn(Math, 'random').mockReturnValue(0);
      const { ai, module, hooks, reminds } = setup();
      seedRemind(reminds);
      const { asMessage, reply } = createFakeMessage(ai, { text: 'やったよ' });

      await hooks.contextHook!('remind-1', asMessage, { id: 'remind-1' });

      expect(reminds.count()).toBe(0);
      expect(ai.unsubscribeReply).toHaveBeenCalledWith(module, 'remind-1');
      expect(reply).toHaveBeenCalledWith(serifs.reminder.done('たろう')[0]);
    });

    it('cancels the reminder on request', async () => {
      const { ai, hooks, reminds } = setup();
      seedRemind(reminds);
      const { asMessage, reply } = createFakeMessage(ai, {
        text: 'やっぱりやめる',
      });

      await hooks.contextHook!('remind-1', asMessage, { id: 'remind-1' });

      expect(reminds.count()).toBe(0);
      expect(reply).toHaveBeenCalledWith(serifs.reminder.cancel);
    });

    it('refuses completion from another user and keeps the reminder', async () => {
      const { ai, hooks, reminds } = setup();
      seedRemind(reminds);
      const { asMessage, reply } = createFakeMessage(ai, {
        text: 'やった',
        userId: 'user-2',
      });

      await hooks.contextHook!('remind-1', asMessage, { id: 'remind-1' });

      expect(reminds.count()).toBe(1);
      expect(ai.unsubscribeReply).not.toHaveBeenCalled();
      expect(reply).toHaveBeenCalledWith(serifs.reminder.doneFromInvalidUser);
    });

    it('lets unrelated chat replies fall through and stops watching that chat', async () => {
      const { ai, module, hooks, reminds } = setup();
      seedRemind(reminds, { isChat: true });
      const { asMessage, reply } = createFakeMessage(ai, {
        text: 'ところで今日は晴れだね',
        isChat: true,
      });

      await expect(
        hooks.contextHook!('user-1', asMessage, { id: 'remind-1' })
      ).resolves.toBe(false);

      expect(reminds.count()).toBe(1);
      expect(ai.unsubscribeReply).toHaveBeenCalledWith(module, 'user-1');
      expect(reply).not.toHaveBeenCalled();
    });

    it('drops the subscription when the reminder no longer exists', async () => {
      const { ai, module, hooks } = setup();
      const { asMessage, reply } = createFakeMessage(ai, { text: 'やった' });

      await hooks.contextHook!('stale', asMessage, { id: 'missing' });

      expect(ai.unsubscribeReply).toHaveBeenCalledWith(module, 'stale');
      expect(reply).not.toHaveBeenCalled();
    });
  });

  describe('timeoutCallback', () => {
    it('renotes the reminder, re-subscribes to the nag, and reschedules', async () => {
      const { ai, module, hooks, reminds } = setup();
      seedRemind(reminds);

      await hooks.timeoutCallback!({ id: 'remind-1' });

      expect(ai.post).toHaveBeenCalledWith({
        renoteId: 'remind-1',
        text: `@taro ${serifs.reminder.notify('たろう')}`,
      });
      expect(reminds.findOne({ id: 'remind-1' })?.times).toBe(1);
      expect(ai.subscribeReply).toHaveBeenCalledWith(
        module,
        'remind-1',
        false,
        'posted-1',
        { id: 'remind-1' }
      );
      expect(ai.setTimeoutWithPersistence).toHaveBeenCalledWith(
        module,
        TWELVE_HOURS,
        { id: 'remind-1' }
      );
    });

    it('renotes the quoted note for quote-only reminders', async () => {
      const { ai, hooks, reminds } = setup();
      seedRemind(reminds, { thing: null, quoteId: 'quoted-1' });

      await hooks.timeoutCallback!({ id: 'remind-1' });

      expect(ai.post).toHaveBeenCalledWith(
        expect.objectContaining({ renoteId: 'quoted-1' })
      );
    });

    it('nags through chat for chat reminders', async () => {
      const { ai, module, hooks, reminds } = setup();
      seedRemind(reminds, { isChat: true });

      await hooks.timeoutCallback!({ id: 'remind-1' });

      expect(ai.sendMessage).toHaveBeenCalledWith('user-1', {
        text: serifs.reminder.notifyWithThing('牛乳', 'たろう'),
      });
      expect(ai.post).not.toHaveBeenCalled();
      expect(ai.subscribeReply).toHaveBeenCalledWith(
        module,
        'remind-1',
        true,
        'user-1',
        { id: 'remind-1' }
      );
    });

    it('forgets the reminder when the renote target is gone (HTTP 400)', async () => {
      const { ai, module, hooks, reminds } = setup();
      seedRemind(reminds);
      ai.post.mockRejectedValueOnce({ response: { statusCode: 400 } });

      await hooks.timeoutCallback!({ id: 'remind-1' });

      expect(reminds.count()).toBe(0);
      expect(ai.unsubscribeReply).toHaveBeenCalledWith(module, 'remind-1');
      expect(ai.setTimeoutWithPersistence).not.toHaveBeenCalled();
    });

    it('keeps the reminder without rescheduling on other post failures', async () => {
      const { ai, hooks, reminds } = setup();
      seedRemind(reminds);
      ai.post.mockRejectedValueOnce({ response: { statusCode: 500 } });

      await hooks.timeoutCallback!({ id: 'remind-1' });

      expect(reminds.count()).toBe(1);
      expect(ai.unsubscribeReply).not.toHaveBeenCalled();
      expect(ai.subscribeReply).not.toHaveBeenCalled();
      expect(ai.setTimeoutWithPersistence).not.toHaveBeenCalled();
    });

    it('does nothing for reminders that were already completed', async () => {
      const { ai, hooks } = setup();

      await hooks.timeoutCallback!({ id: 'missing' });

      expect(ai.post).not.toHaveBeenCalled();
      expect(ai.sendMessage).not.toHaveBeenCalled();
    });
  });
});
