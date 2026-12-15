import { beforeEach, describe, expect, it, vi } from 'vitest';
import type 藍 from '../src/ai.js';
import { initConfig } from '../src/config/index.js';
import { ModuleCapabilityRegistry } from '../src/capabilities/runtime.js';
import type { CapabilityExecutionContext } from '../src/capabilities/types.js';
import type Message from '../src/message.js';
import MisskeyActionsModule from '../src/modules/misskey-actions/index.js';
import {
  bindPendingMisskeyActionConfirmationNote,
  clearPendingMisskeyActionConfirmations,
  consumePendingMisskeyActionConfirmation,
  getPendingMisskeyActionConfirmation,
  setPendingMisskeyActionConfirmation,
} from '../src/modules/misskey-actions/pending-confirmations.js';
import { resolveTestConfig } from './test-config.js';

type ApiCall = {
  endpoint: string;
  param?: Record<string, unknown>;
};

function toolCall(
  name: string,
  args: Record<string, unknown>
): {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
} {
  return {
    id: `call-${name}`,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

function createRuntime(
  options: {
    verifiedMasterUserId?: boolean;
    apiImpl?: (
      endpoint: string,
      param?: Record<string, unknown>
    ) => Promise<unknown>;
    postImpl?: (param: Record<string, unknown>) => Promise<unknown>;
    hasThirdPartyContext?: boolean;
    isConfirmedWriteAction?: boolean;
  } = {}
) {
  const calls: ApiCall[] = [];
  const api = vi.fn(
    async (endpoint: string, param?: Record<string, unknown>) => {
      calls.push({ endpoint, param });
      if (options.apiImpl) return options.apiImpl(endpoint, param);
      return undefined;
    }
  );
  const post = vi.fn(async (param: Record<string, unknown>) => {
    calls.push({ endpoint: 'post', param });
    if (options.postImpl) return options.postImpl(param);
    return {
      id: 'created-note-id',
      visibility: param.visibility ?? 'home',
    };
  });
  const ai = {
    account: { id: 'bot-account-id' },
    api,
    post,
  } as unknown as 藍;
  const ctx: CapabilityExecutionContext = {
    ai,
    msg: {
      id: 'msg-1',
      userId: 'master-uid',
      user: { id: 'master-uid', username: 'admin', host: null },
    } as Message,
    isMaster: true,
    isVerifiedMasterUserId: options.verifiedMasterUserId !== false,
    hasThirdPartyContext: options.hasThirdPartyContext === true,
    isConfirmedWriteAction: options.isConfirmedWriteAction === true,
    log: () => {},
  };
  const registry = new ModuleCapabilityRegistry([new MisskeyActionsModule()]);
  return { runtime: registry.createRuntime(ctx), calls, api, post, ctx };
}

describe('misskey-actions capabilities', () => {
  beforeEach(() => {
    clearPendingMisskeyActionConfirmations();
    initConfig(resolveTestConfig({ host: 'https://example.com' }));
  });

  it('exposes write actions only to the verified master user ID', () => {
    const unverified = createRuntime({ verifiedMasterUserId: false });
    expect(unverified.runtime.getToolSpecs()).toEqual([]);

    const verified = createRuntime();
    expect(
      verified.runtime.getToolSpecs().map((tool) => tool.function.name)
    ).toEqual([
      'misskey_follow_user',
      'misskey_unfollow_user',
      'misskey_create_note',
      'misskey_delete_note',
      'misskey_renote_note',
      'misskey_unrenote_note',
      'misskey_react_note',
      'misskey_unreact_note',
    ]);
  });

  it('hides reaction creation when misskey reactions are disabled', () => {
    initConfig(
      resolveTestConfig({
        host: 'https://example.com',
        aichat: { tools: { misskey: { allowReaction: false } } },
      })
    );
    const verified = createRuntime();
    const names = verified.runtime
      .getToolSpecs()
      .map((tool) => tool.function.name);

    expect(names).not.toContain('misskey_react_note');
    expect(names).toContain('misskey_unreact_note');
  });

  it('resolves a remote acct and follows the resolved user', async () => {
    const { runtime, calls } = createRuntime({
      apiImpl: async (endpoint) => {
        if (endpoint === 'users/show') {
          return {
            id: 'target-user-id',
            username: '_kokt',
            host: 'simkey.net',
            isFollowing: false,
          };
        }
        return undefined;
      },
    });

    const result = await runtime.execute(
      toolCall('misskey_follow_user', { username: '@_kokt@simkey.net' })
    );

    expect(JSON.parse(result).status).toBe('ok');
    expect(calls).toEqual([
      {
        endpoint: 'users/show',
        param: { username: '_kokt', host: 'simkey.net' },
      },
      { endpoint: 'following/create', param: { userId: 'target-user-id' } },
    ]);
  });

  it('does not refollow a user who is already followed', async () => {
    const { runtime, calls } = createRuntime({
      apiImpl: async (endpoint) => {
        if (endpoint === 'users/show') {
          return {
            id: 'target-user-id',
            username: 'target',
            host: null,
            isFollowing: true,
          };
        }
        return undefined;
      },
    });

    const result = await runtime.execute(
      toolCall('misskey_follow_user', { userId: 'target-user-id' })
    );

    expect(JSON.parse(result).data.alreadyFollowing).toBe(true);
    expect(calls.some((call) => call.endpoint === 'following/create')).toBe(
      false
    );
  });

  it('creates a note through the normal posting wrapper and returns the created ID', async () => {
    const { runtime, post } = createRuntime();

    const result = await runtime.execute(
      toolCall('misskey_create_note', {
        text: '投稿テスト',
        visibility: 'home',
        cw: 'cw',
        localOnly: true,
      })
    );

    const parsed = JSON.parse(result);
    expect(parsed.status).toBe('ok');
    expect(parsed.createdNoteIds).toEqual(['created-note-id']);
    expect(post).toHaveBeenCalledWith({
      text: '投稿テスト',
      visibility: 'home',
      cw: 'cw',
      localOnly: true,
    });
  });

  it('passes reply and quote renote IDs through note creation', async () => {
    const { runtime, post } = createRuntime();

    const result = await runtime.execute(
      toolCall('misskey_create_note', {
        text: '引用テスト',
        replyId: 'https://example.com/notes/reply1',
        renoteId: 'quote1',
      })
    );

    expect(JSON.parse(result).status).toBe('ok');
    expect(post).toHaveBeenCalledWith({
      text: '引用テスト',
      replyId: 'reply1',
      renoteId: 'quote1',
    });
  });

  it('does not post a standalone note when reply or quote IDs are invalid', async () => {
    const { runtime, post } = createRuntime();

    const result = await runtime.execute(
      toolCall('misskey_create_note', {
        text: '投稿テスト',
        replyId: 'not-a-note-id',
      })
    );

    expect(JSON.parse(result).status).toBe('error');
    expect(result).toContain('replyId が不正');
    expect(post).not.toHaveBeenCalled();
  });

  it('renotes and unrenotes the target note', async () => {
    const { runtime, calls, post } = createRuntime();

    const renoteResult = await runtime.execute(
      toolCall('misskey_renote_note', { noteId: 'note1' })
    );
    const unrenoteResult = await runtime.execute(
      toolCall('misskey_unrenote_note', { noteId: 'note1' })
    );

    expect(JSON.parse(renoteResult).createdNoteIds).toEqual([
      'created-note-id',
    ]);
    expect(post).toHaveBeenCalledWith({ renoteId: 'note1' });
    expect(calls).toContainEqual({
      endpoint: 'notes/unrenote',
      param: { noteId: 'note1' },
    });
    expect(JSON.parse(unrenoteResult).status).toBe('ok');
  });

  it('refuses to delete a note not owned by the bot account', async () => {
    const { runtime, calls } = createRuntime({
      apiImpl: async (endpoint) => {
        if (endpoint === 'notes/show') {
          return { id: 'note1', userId: 'other-user-id' };
        }
        return undefined;
      },
    });

    const result = await runtime.execute(
      toolCall('misskey_delete_note', { noteId: 'note1' })
    );

    expect(JSON.parse(result).status).toBe('error');
    expect(result).toContain('botアカウントの投稿ではない');
    expect(calls.some((call) => call.endpoint === 'notes/delete')).toBe(false);
  });

  it('rejects note URLs from other servers instead of treating them as local IDs', async () => {
    const { runtime, api } = createRuntime();

    const result = await runtime.execute(
      toolCall('misskey_react_note', {
        noteId: 'https://remote.example/notes/note1',
        reaction: '👍',
      })
    );

    expect(JSON.parse(result).status).toBe('error');
    expect(api).not.toHaveBeenCalled();
  });

  it('creates and deletes reactions', async () => {
    const { runtime, calls } = createRuntime();

    const createResult = await runtime.execute(
      toolCall('misskey_react_note', {
        noteId: 'https://example.com/notes/note1',
        reaction: '👍',
      })
    );
    const deleteResult = await runtime.execute(
      toolCall('misskey_unreact_note', { noteId: 'note1' })
    );

    expect(JSON.parse(createResult).status).toBe('ok');
    expect(JSON.parse(deleteResult).status).toBe('ok');
    expect(calls).toContainEqual({
      endpoint: 'notes/reactions/create',
      param: { noteId: 'note1', reaction: '👍' },
    });
    expect(calls).toContainEqual({
      endpoint: 'notes/reactions/delete',
      param: { noteId: 'note1' },
    });
  });

  it('defers write actions in third-party context until explicit confirmation', async () => {
    const initial = createRuntime({ hasThirdPartyContext: true });

    const initialResult = await initial.runtime.execute(
      toolCall('misskey_react_note', { noteId: 'note1', reaction: '👍' })
    );

    const parsedInitial = JSON.parse(initialResult);
    expect(parsedInitial.status).toBe('needs_confirmation');
    expect(parsedInitial.data.args).toEqual({
      noteId: 'note1',
      reaction: '👍',
    });
    expect(initial.api).not.toHaveBeenCalled();

    const pending = getPendingMisskeyActionConfirmation('master-uid');
    expect(pending?.sourceMessageId).toBe('msg-1');
    expect(pending?.items).toEqual([
      {
        capabilityName: 'misskey_react_note',
        args: { noteId: 'note1', reaction: '👍' },
      },
    ]);

    const confirmed = createRuntime({
      hasThirdPartyContext: true,
      isConfirmedWriteAction: true,
    });
    const confirmedResult = await confirmed.runtime.execute(
      toolCall(pending!.items[0].capabilityName, pending!.items[0].args)
    );

    expect(JSON.parse(confirmedResult).status).toBe('ok');
    expect(confirmed.api).toHaveBeenCalledWith('notes/reactions/create', {
      noteId: 'note1',
      reaction: '👍',
    });
  });

  it('groups actions from the same source message and replaces stale pending actions', () => {
    setPendingMisskeyActionConfirmation(
      'master-uid',
      'msg-1',
      'misskey_react_note',
      { noteId: 'note1', reaction: '👍' },
      1000
    );
    setPendingMisskeyActionConfirmation(
      'master-uid',
      'msg-1',
      'misskey_renote_note',
      { noteId: 'note1' },
      1001
    );

    expect(
      getPendingMisskeyActionConfirmation('master-uid', 1002)?.items
    ).toHaveLength(2);

    setPendingMisskeyActionConfirmation(
      'master-uid',
      'msg-2',
      'misskey_unreact_note',
      { noteId: 'note1' },
      1003
    );
    const replacement = getPendingMisskeyActionConfirmation('master-uid', 1004);
    expect(replacement?.sourceMessageId).toBe('msg-2');
    expect(replacement?.items).toHaveLength(1);
  });

  it('consumes only exact confirmation or cancellation text', () => {
    setPendingMisskeyActionConfirmation(
      'master-uid',
      'msg-1',
      'misskey_react_note',
      { noteId: 'note1', reaction: '👍' },
      1000
    );

    expect(
      consumePendingMisskeyActionConfirmation('master-uid', '実行します', 1001)
    ).toBeNull();
    expect(
      getPendingMisskeyActionConfirmation('master-uid', 1001)
    ).not.toBeNull();

    const cancel = consumePendingMisskeyActionConfirmation(
      'master-uid',
      ' キャンセル ',
      1002
    );
    expect(cancel?.action).toBe('cancel');
    expect(getPendingMisskeyActionConfirmation('master-uid', 1003)).toBeNull();

    const expired = setPendingMisskeyActionConfirmation(
      'master-uid',
      'msg-1',
      'misskey_react_note',
      { noteId: 'note1', reaction: '👍' },
      1000
    );
    expect(
      consumePendingMisskeyActionConfirmation(
        'master-uid',
        '実行',
        expired.expiresAt
      )
    ).toBeNull();
  });

  it('consumes note confirmations only when they reply to the bound confirmation prompt', () => {
    setPendingMisskeyActionConfirmation(
      'master-uid',
      'msg-2',
      'misskey_react_note',
      { noteId: 'note2', reaction: '👍' },
      1000
    );

    expect(
      consumePendingMisskeyActionConfirmation(
        'master-uid',
        '実行',
        1001,
        'prompt-1',
        true
      )
    ).toBeNull();

    bindPendingMisskeyActionConfirmationNote(
      'master-uid',
      'msg-2',
      'prompt-2',
      1002
    );
    expect(
      consumePendingMisskeyActionConfirmation(
        'master-uid',
        '実行',
        1003,
        'prompt-1',
        true
      )
    ).toBeNull();
    expect(
      getPendingMisskeyActionConfirmation('master-uid', 1004)
    ).not.toBeNull();

    const confirmed = consumePendingMisskeyActionConfirmation(
      'master-uid',
      '実行',
      1005,
      'prompt-2',
      true
    );
    expect(confirmed?.action).toBe('confirm');
    expect(confirmed?.pending.items[0].args).toEqual({
      noteId: 'note2',
      reaction: '👍',
    });
  });

  it('denies direct capability execution without verified master user ID', async () => {
    const { ctx, api } = createRuntime({ verifiedMasterUserId: false });
    const capability = new MisskeyActionsModule()
      .getModuleCapabilities()
      .find((item) => item.name === 'misskey_follow_user');

    const result = await capability?.execute({ userId: 'target-user-id' }, ctx);

    expect(result?.status).toBe('denied');
    expect(api).not.toHaveBeenCalled();
  });

  it('validates required arguments before executing', async () => {
    const { runtime, api, post } = createRuntime();

    const result = await runtime.execute(
      toolCall('misskey_react_note', { noteId: 'note1' })
    );

    expect(result).toContain('invalid misskey_react_note arguments');
    expect(api).not.toHaveBeenCalled();
    expect(post).not.toHaveBeenCalled();
  });
});
