import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import BirthdayModule from '../src/modules/birthday/index.js';
import serifs from '../src/serifs.js';
import {
  createFakeAi,
  flushPromises,
  installModule,
  makeFriendDoc,
} from './module-harness.js';

function friend(userId: string, birthday: string, love: number, name?: string) {
  return makeFriendDoc(userId, {
    name,
    love,
    user: { id: userId, username: userId, host: null, birthday },
  });
}

describe('BirthdayModule', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 2026-06-15T15:30Z は JST で 06-16
    vi.setSystemTime(new Date('2026-06-15T15:30:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('congratulates close friends born today using the Asia/Tokyo date', async () => {
    const fake = createFakeAi([
      friend('close', '2000-06-16', 5, 'はなこ'),
      friend('stranger', '1999-06-16', 2, 'だれか'),
      friend('other-day', '2000-06-15', 10, 'きのう'),
    ]);
    const { module } = installModule(new BirthdayModule(), fake.ai);
    await flushPromises();

    expect(fake.ai.repos.friends.findBornOn).toHaveBeenCalledWith('06-16');
    expect(fake.ai.sendMessage).toHaveBeenCalledTimes(1);
    expect(fake.ai.sendMessage).toHaveBeenCalledWith('close', {
      text: serifs.birthday.happyBirthday('はなこ'),
    });
    expect(fake.friends.get('close')?.perModulesData).toEqual({
      birthday: { lastBirthdayChecked: '06-16' },
    });
    expect(fake.ai.repos.friends.save).toHaveBeenCalled();

    module.dispose();
  });

  it('sends the greeting only once per day across periodic crawls', async () => {
    const fake = createFakeAi([friend('close', '2000-06-16', 3)]);
    const { module } = installModule(new BirthdayModule(), fake.ai);
    await flushPromises();

    await vi.advanceTimersByTimeAsync(1000 * 60 * 3 * 2);

    expect(fake.ai.repos.friends.findBornOn).toHaveBeenCalledTimes(3);
    expect(fake.ai.sendMessage).toHaveBeenCalledTimes(1);
    expect(fake.ai.sendMessage).toHaveBeenCalledWith('close', {
      text: serifs.birthday.happyBirthday(undefined),
    });

    module.dispose();
  });

  it('greets again on the next birthday', async () => {
    const fake = createFakeAi([
      makeFriendDoc('close', {
        love: 3,
        user: {
          id: 'close',
          username: 'close',
          host: null,
          birthday: '2000-06-16',
        },
        perModulesData: { birthday: { lastBirthdayChecked: '06-15' } },
      }),
    ]);
    const { module } = installModule(new BirthdayModule(), fake.ai);
    await flushPromises();

    expect(fake.ai.sendMessage).toHaveBeenCalledTimes(1);

    module.dispose();
  });
});
