import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import type Message from '../src/message.js';
import FollowModule from '../src/modules/follow/index.js';
import { resolveTestConfig } from './test-config.js';

function createModule(
  apiImpl?: (endpoint: string, param?: unknown) => unknown
) {
  const api = vi.fn(async (endpoint: string, param?: unknown) =>
    apiImpl?.(endpoint, param)
  );
  const module = new FollowModule();
  (module as unknown as { ai: unknown }).ai = {
    account: { username: 'ai' },
    api,
    relationship: { isMaster: () => false },
    log: () => {},
  };
  const mentionHook = (
    module as unknown as {
      mentionHook: (msg: Message) => Promise<false | object>;
    }
  ).mentionHook;
  return { mentionHook, api };
}

function message(text: string): Message {
  return {
    text,
    userId: 'speaker-id',
    user: { id: 'speaker-id', username: 'speaker', host: null },
    friend: { love: 0 },
    reply: vi.fn(async () => undefined),
  } as unknown as Message;
}

describe('follow module mention routing', () => {
  beforeEach(() => {
    initConfig(resolveTestConfig());
  });

  it('does not treat a message mentioning another user as a self-follow request when orchestrator is enabled', async () => {
    initConfig(
      resolveTestConfig({
        aichat: { orchestrator: { enabled: true, mode: 'hybrid' } },
      })
    );
    const { mentionHook, api } = createModule();

    const result = await mentionHook(message('@ai @target をフォローして'));

    expect(result).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it('treats a host-qualified mention of the bot as the bot itself', async () => {
    initConfig(
      resolveTestConfig({
        aichat: { orchestrator: { enabled: true, mode: 'hybrid' } },
      })
    );
    const { mentionHook, api } = createModule((endpoint) => {
      if (endpoint === 'users/show') {
        return { id: 'speaker-id', host: null, isFollowing: false };
      }
      return undefined;
    });

    const result = await mentionHook(message('@ai@example.com フォローして'));

    expect(result).toEqual({ reaction: 'like' });
    expect(api).toHaveBeenCalledWith('following/create', {
      userId: 'speaker-id',
    });
  });

  it('keeps the legacy targeted-text behavior when orchestrator is disabled', async () => {
    const { mentionHook, api } = createModule((endpoint) => {
      if (endpoint === 'users/show') {
        return { id: 'speaker-id', host: null, isFollowing: false };
      }
      return undefined;
    });

    const result = await mentionHook(message('@ai @target をフォローして'));

    expect(result).toEqual({ reaction: 'like' });
    expect(api).toHaveBeenCalledWith('following/create', {
      userId: 'speaker-id',
    });
  });

  it('keeps the legacy self-follow behavior without another user mention', async () => {
    const { mentionHook, api } = createModule((endpoint) => {
      if (endpoint === 'users/show') {
        return { id: 'speaker-id', host: null, isFollowing: false };
      }
      return undefined;
    });

    const result = await mentionHook(message('@ai フォローして'));

    expect(result).toEqual({ reaction: 'like' });
    expect(api).toHaveBeenCalledWith('users/show', { userId: 'speaker-id' });
    expect(api).toHaveBeenCalledWith('following/create', {
      userId: 'speaker-id',
    });
  });
});
