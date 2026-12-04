import { beforeEach, describe, expect, it } from 'vitest';
import { initConfig } from '../src/config/index.js';
import TimerModule from '../src/modules/timer/index.js';
import serifs from '../src/serifs.js';
import {
  createFakeAi,
  createFakeMessage,
  installModule,
  makeFriendDoc,
} from './module-harness.js';
import { resolveTestConfig } from './test-config.js';

function setup() {
  const fake = createFakeAi([makeFriendDoc('user-1', { name: 'たろう' })]);
  const { module, hooks } = installModule(new TimerModule(), fake.ai);
  return { ...fake, module, hooks };
}

describe('TimerModule', () => {
  beforeEach(() => {
    initConfig(resolveTestConfig({ host: 'https://example.com', i: 'token' }));
  });

  it('schedules a persistent timer that carries the reply context', async () => {
    const { ai, module, hooks } = setup();
    const { asMessage, reply } = createFakeMessage(ai, {
      text: '1時間30分',
      visibility: 'specified',
      visibleUserIds: ['user-1'],
    });

    await expect(hooks.mentionHook!(asMessage)).resolves.toBe(true);

    expect(reply).toHaveBeenCalledWith(serifs.timer.set);
    expect(ai.setTimeoutWithPersistence).toHaveBeenCalledWith(
      module,
      5_400_000,
      {
        isChat: false,
        msgId: 'note-1',
        userId: 'user-1',
        time: '1時間30分',
        visibility: 'specified',
        visibleUserIds: ['user-1'],
      }
    );
  });

  it('ignores mentions without a duration', async () => {
    const { ai, hooks } = setup();
    const { asMessage, reply } = createFakeMessage(ai, { text: 'こんにちは' });

    await expect(hooks.mentionHook!(asMessage)).resolves.toBe(false);
    expect(reply).not.toHaveBeenCalled();
    expect(ai.setTimeoutWithPersistence).not.toHaveBeenCalled();
  });

  it.each([
    ['25時間', serifs.timer.tooLong],
    ['0秒', serifs.timer.invalid],
  ])('rejects %s without scheduling', async (text, expected) => {
    const { ai, hooks } = setup();
    const { asMessage, reply } = createFakeMessage(ai, { text });

    await expect(hooks.mentionHook!(asMessage)).resolves.toBe(true);
    expect(reply).toHaveBeenCalledWith(expected);
    expect(ai.setTimeoutWithPersistence).not.toHaveBeenCalled();
  });

  it('replies to the original note with its visibility when the timer fires', async () => {
    const { ai, hooks } = setup();

    await hooks.timeoutCallback!({
      isChat: false,
      msgId: 'note-1',
      userId: 'user-1',
      time: '3分',
      visibility: 'home',
      visibleUserIds: undefined,
    });

    expect(ai.post).toHaveBeenCalledWith({
      replyId: 'note-1',
      text: serifs.timer.notify('3分', 'たろう'),
      visibility: 'home',
      visibleUserIds: undefined,
    });
    expect(ai.sendMessage).not.toHaveBeenCalled();
  });

  it('notifies through chat for chat timers and skips unknown users', async () => {
    const { ai, hooks } = setup();

    await hooks.timeoutCallback!({
      isChat: true,
      msgId: 'chat-1',
      userId: 'user-1',
      time: '10秒',
    });
    await hooks.timeoutCallback!({
      isChat: true,
      msgId: 'chat-2',
      userId: 'unknown-user',
      time: '10秒',
    });

    expect(ai.sendMessage).toHaveBeenCalledTimes(1);
    expect(ai.sendMessage).toHaveBeenCalledWith('user-1', {
      text: serifs.timer.notify('10秒', 'たろう'),
    });
    expect(ai.post).not.toHaveBeenCalled();
  });

  it('exposes a capability that validates, dedupes, and schedules timers', async () => {
    const { ai, asAi, module } = setup();
    const [capability] = module.getModuleCapabilities();
    const { asMessage } = createFakeMessage(ai, { text: null, isChat: true });
    const ctx = { ai: asAi, msg: asMessage, isMaster: false, log: () => {} };

    expect(capability.getDedupeKey!({ minutes: 90 })).toEqual({
      durationMs: 5_400_000,
    });
    expect(capability.getDedupeKey!({ hours: 1, minutes: 30 })).toEqual({
      durationMs: 5_400_000,
    });

    await expect(capability.execute({ hours: 25 }, ctx)).resolves.toMatchObject(
      { status: 'error' }
    );
    expect(ai.setTimeoutWithPersistence).not.toHaveBeenCalled();

    await expect(
      capability.execute({ minutes: 5 }, ctx)
    ).resolves.toMatchObject({
      status: 'ok',
      data: { durationMs: 300_000, durationLabel: '5分', target: 'chat' },
    });
    expect(ai.setTimeoutWithPersistence).toHaveBeenCalledWith(
      module,
      300_000,
      expect.objectContaining({ isChat: true, userId: 'user-1', time: '5分' })
    );
  });
});
