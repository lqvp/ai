import { beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import type Message from '../src/message.js';
import FollowModule from '../src/modules/follow/index.js';
import { resolveTestConfig } from './test-config.js';

function createModule(
  apiImpl?: (endpoint: string, param?: unknown) => unknown,
  options: {
    isMaster?: boolean;
    verifiedMasterUserId?: boolean;
    aichatActive?: boolean;
  } = {}
) {
  const api = vi.fn(async (endpoint: string, param?: unknown) =>
    apiImpl?.(endpoint, param)
  );
  const module = new FollowModule();
  (module as unknown as { ai: unknown }).ai = {
    account: { username: 'ai' },
    api,
    modules: [
      {
        name: 'aichat',
        getInstallState: () =>
          options.aichatActive === false ? 'disabled' : 'active',
      },
    ],
    relationship: {
      isMaster: () => options.isMaster === true,
      isVerifiedMasterUserId: () => options.verifiedMasterUserId === true,
    },
    log: () => {},
  };
  const mentionHook = (
    module as unknown as {
      mentionHook: (msg: Message) => Promise<false | object>;
    }
  ).mentionHook;
  return { mentionHook, api };
}

function message(
  text: string,
  options: { replyId?: string | null; quoteId?: string | null } = {}
): Message {
  return {
    text,
    replyId: options.replyId ?? null,
    quoteId: options.quoteId ?? null,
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

  it('defers follow requests in reply context for a verified master', async () => {
    initConfig(
      resolveTestConfig({
        aichat: { orchestrator: { enabled: true, mode: 'hybrid' } },
      })
    );
    const { mentionHook, api } = createModule(undefined, {
      isMaster: true,
      verifiedMasterUserId: true,
    });

    const result = await mentionHook(
      message('@ai このユーザーをフォローして', { replyId: 'target-note-id' })
    );

    expect(result).toBe(false);
    expect(api).not.toHaveBeenCalled();
  });

  it('keeps legacy self-follow in reply context without a verified master ID', async () => {
    initConfig(
      resolveTestConfig({
        aichat: { orchestrator: { enabled: true, mode: 'hybrid' } },
      })
    );
    const { mentionHook, api } = createModule(
      (endpoint) => {
        if (endpoint === 'users/show') {
          return { id: 'speaker-id', host: null, isFollowing: false };
        }
        return undefined;
      },
      { isMaster: true, verifiedMasterUserId: false }
    );

    const result = await mentionHook(
      message('@ai フォローして', { replyId: 'target-note-id' })
    );

    expect(result).toEqual({ reaction: 'like' });
    expect(api).toHaveBeenCalledWith('following/create', {
      userId: 'speaker-id',
    });
  });

  it('keeps legacy self-follow when the aichat module is disabled', async () => {
    initConfig(
      resolveTestConfig({
        aichat: { orchestrator: { enabled: true, mode: 'hybrid' } },
      })
    );
    const { mentionHook, api } = createModule(
      (endpoint) => {
        if (endpoint === 'users/show') {
          return { id: 'speaker-id', host: null, isFollowing: false };
        }
        return undefined;
      },
      {
        isMaster: true,
        verifiedMasterUserId: true,
        aichatActive: false,
      }
    );

    const result = await mentionHook(
      message('@ai フォローして', { replyId: 'target-note-id' })
    );

    expect(result).toEqual({ reaction: 'like' });
    expect(api).toHaveBeenCalledWith('following/create', {
      userId: 'speaker-id',
    });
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
