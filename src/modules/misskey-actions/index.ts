import type {
  CapabilityExecutionContext,
  CapabilityResult,
  ModuleCapability,
} from '@/capabilities/types.js';
import config from '@/config/index.js';
import Module from '@/module.js';
import type { Note, UserDetailed } from '@/misskey/types.js';
import { stringifyError } from '@/services/errors.js';
import { UserFormatter } from '@/utils/user-formatter.js';
import {
  MISSKEY_ACTION_CANCEL_TEXT,
  MISSKEY_ACTION_CONFIRM_TEXT,
  setPendingMisskeyActionConfirmation,
} from './pending-confirmations.js';

const MAX_NOTE_TEXT_CHARS = 3000;
const MAX_CW_CHARS = 100;
const MAX_ID_CHARS = 64;
const MAX_NOTE_INPUT_CHARS = 2048;
const MAX_EMOJI_CHARS = 100;

type UserTarget =
  | { kind: 'id'; userId: string }
  | { kind: 'acct'; username: string; host?: string };

function optionalString(
  args: Record<string, unknown>,
  key: string
): string | undefined {
  const value = args[key];
  return typeof value === 'string' && value.trim() !== ''
    ? value.trim()
    : undefined;
}

function optionalNoteId(
  args: Record<string, unknown>,
  key = 'noteId'
): string | undefined {
  const raw = optionalString(args, key);
  if (!raw) return undefined;
  if (/^[a-zA-Z0-9]{1,64}$/.test(raw)) return raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const localHost = new URL(config.server.host).host;
      if (url.host !== localHost) return undefined;
      const match = url.pathname.match(/^\/notes\/([a-zA-Z0-9]{1,64})\/?$/);
      if (match) return match[1];
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function normalizeUserTarget(
  args: Record<string, unknown>
): UserTarget | { error: string } {
  const userId = optionalString(args, 'userId');
  if (userId) return { kind: 'id', userId };

  let username = optionalString(args, 'username');
  if (!username) {
    return { error: 'userId または username を指定してください。' };
  }

  if (username.startsWith('@')) username = username.slice(1);
  let host = optionalString(args, 'host');
  const acctParts = username.split('@');
  if (acctParts.length > 2) {
    return { error: 'username は @user@host 形式で指定してください。' };
  }
  if (acctParts.length === 2) {
    username = acctParts[0];
    const embeddedHost = acctParts[1];
    if (host && host !== embeddedHost) {
      return { error: 'username に含まれる host と host 引数が一致しません。' };
    }
    host = embeddedHost;
  }

  if (!/^[a-zA-Z0-9_]{1,64}$/.test(username)) {
    return { error: 'username が不正です。' };
  }
  if (host != null && !/^[a-zA-Z0-9.-]{1,253}$/.test(host)) {
    return { error: 'host が不正です。' };
  }

  return { kind: 'acct', username, host };
}

function targetDedupeKey(args: Record<string, unknown>): unknown {
  const target = normalizeUserTarget(args);
  if ('error' in target) return args;
  return target;
}

function noteIdArgs(noteIdDescription = '対象ノートID') {
  return {
    noteId: {
      type: 'string',
      minLength: 1,
      maxLength: MAX_NOTE_INPUT_CHARS,
      description: `${noteIdDescription}。Misskeyの /notes/... URLも指定できます。`,
    },
  };
}

function userTargetArgs() {
  return {
    userId: {
      type: 'string',
      minLength: 1,
      maxLength: MAX_ID_CHARS,
      description:
        '対象ユーザーID。分かっている場合はこれを使い、username/hostより優先されます。',
    },
    username: {
      type: 'string',
      minLength: 1,
      maxLength: 320,
      description:
        '対象ユーザー名。@user または @user@example.com 形式でも指定できます。',
    },
    host: {
      type: 'string',
      minLength: 1,
      maxLength: 253,
      description:
        'リモートユーザーのホスト。usernameにhostが含まれる場合は省略できます。',
    },
  };
}

function formatTargetUser(user: UserDetailed): string {
  return UserFormatter.formatUserForLog(user);
}

function errorResult(summary: string, data?: unknown): CapabilityResult {
  return { status: 'error', summary, ...(data === undefined ? {} : { data }) };
}

function unverifiedMasterResult(
  ctx: CapabilityExecutionContext
): CapabilityResult | null {
  if (ctx.isVerifiedMasterUserId === true) return null;
  return {
    status: 'denied',
    summary:
      'この操作は bot.masterUserId に厳密一致するローカルmasterだけが実行できます。',
  };
}

export default class MisskeyActionsModule extends Module {
  public readonly name = 'misskey-actions';

  public getModuleCapabilities(): ModuleCapability[] {
    const highPrivilege = {
      masterOnly: true,
      requiresMasterUserId: true,
    } as const;

    const capabilities: ModuleCapability[] = [
      {
        ...highPrivilege,
        name: 'misskey_follow_user',
        moduleName: this.name,
        description:
          'botアカウントで指定ユーザーをフォローします。master本人が明示的に他者のフォローを頼んだときだけ使ってください。userIdが不明な場合は先に misskey_search_users で確認できます。',
        examples: [
          '@_kokt@simkey.net をフォローして',
          'このユーザーをフォローして',
        ],
        parameters: {
          type: 'object',
          properties: userTargetArgs(),
          required: [],
        },
        risk: 'user-state',
        publicEffect: true,
        getDedupeKey: targetDedupeKey,
        execute: async (args, ctx) => this.executeFollow(args, ctx, true),
      },
      {
        ...highPrivilege,
        name: 'misskey_unfollow_user',
        moduleName: this.name,
        description:
          'botアカウントで指定ユーザーのフォローを解除します。master本人が明示的に解除を頼んだときだけ使ってください。',
        examples: ['@_kokt@simkey.net のフォローを解除して'],
        parameters: {
          type: 'object',
          properties: userTargetArgs(),
          required: [],
        },
        risk: 'user-state',
        publicEffect: true,
        getDedupeKey: targetDedupeKey,
        execute: async (args, ctx) => this.executeFollow(args, ctx, false),
      },
      {
        ...highPrivilege,
        name: 'misskey_create_note',
        moduleName: this.name,
        description:
          'botアカウントで新規ノートまたは返信ノートを作成します。master本人が投稿内容を明示したときだけ使ってください。内容が曖昧な場合は実行せず確認してください。',
        examples: ['この内容でノートして', 'このノートに返信して'],
        parameters: {
          type: 'object',
          properties: {
            text: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_NOTE_TEXT_CHARS,
              description: '投稿本文。MFMを含められます。',
            },
            visibility: {
              type: 'string',
              enum: ['public', 'home', 'followers'],
              description:
                '公開範囲。省略時はbot設定の既定値。返信では通常省略してください。',
            },
            cw: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_CW_CHARS,
              description: 'Content Warningの注記。必要な場合だけ指定します。',
            },
            localOnly: {
              type: 'boolean',
              description: '連合しないローカル投稿にするか。省略時false。',
            },
            replyId: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_NOTE_INPUT_CHARS,
              description: '返信先ノートID。新規ノートでは省略します。',
            },
            renoteId: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_NOTE_INPUT_CHARS,
              description:
                '引用対象ノートID。text必須の引用RNに使います。通常RNは misskey_renote_note を使ってください。',
            },
          },
          required: ['text'],
        },
        risk: 'public-write',
        publicEffect: true,
        execute: async (args, ctx) => this.executeCreateNote(args, ctx),
      },
      {
        ...highPrivilege,
        name: 'misskey_delete_note',
        moduleName: this.name,
        description:
          'botアカウント自身が作成したノートを削除します。master本人が削除対象を明示したときだけ使ってください。',
        examples: ['さっきのbotのノートを消して'],
        parameters: {
          type: 'object',
          properties: noteIdArgs('削除するノートID'),
          required: ['noteId'],
        },
        risk: 'public-write',
        publicEffect: true,
        execute: async (args, ctx) => {
          const denied = unverifiedMasterResult(ctx);
          if (denied) return denied;
          const noteId = optionalNoteId(args);
          if (!noteId) return errorResult('noteId を指定してください。');
          const owned = await this.ensureOwnedNote(noteId, ctx);
          if ('error' in owned) return errorResult(owned.error);
          try {
            await ctx.ai.api('notes/delete', { noteId });
            return {
              status: 'ok',
              summary: `ノート ${noteId} を削除しました。`,
              data: { noteId },
            };
          } catch (error) {
            return errorResult(
              `ノート ${noteId} の削除に失敗しました: ${stringifyError(error)}`
            );
          }
        },
      },
      {
        ...highPrivilege,
        name: 'misskey_renote_note',
        moduleName: this.name,
        description:
          'botアカウントで指定ノートをリノートします。master本人が明示したときだけ使ってください。引用ではなく通常リノートです。',
        examples: ['このノートをRNして'],
        parameters: {
          type: 'object',
          properties: noteIdArgs('リノートするノートID'),
          required: ['noteId'],
        },
        risk: 'public-write',
        publicEffect: true,
        execute: async (args, ctx) => {
          const denied = unverifiedMasterResult(ctx);
          if (denied) return denied;
          const noteId = optionalNoteId(args);
          if (!noteId) return errorResult('noteId を指定してください。');
          try {
            const created = await ctx.ai.post({ renoteId: noteId });
            return {
              status: 'ok',
              summary: `ノート ${noteId} をリノートしました。`,
              data: { noteId, createdNoteId: created.id },
              createdNoteIds: [created.id],
            };
          } catch (error) {
            return errorResult(
              `ノート ${noteId} のリノートに失敗しました: ${stringifyError(error)}`
            );
          }
        },
      },
      {
        ...highPrivilege,
        name: 'misskey_unrenote_note',
        moduleName: this.name,
        description:
          'botアカウントによる指定ノートのリノートを取り消します。master本人が明示したときだけ使ってください。',
        examples: ['このノートのRNを取り消して'],
        parameters: {
          type: 'object',
          properties: noteIdArgs('リノート解除する対象ノートID'),
          required: ['noteId'],
        },
        risk: 'public-write',
        publicEffect: true,
        execute: async (args, ctx) => {
          const denied = unverifiedMasterResult(ctx);
          if (denied) return denied;
          const noteId = optionalNoteId(args);
          if (!noteId) return errorResult('noteId を指定してください。');
          try {
            await ctx.ai.api('notes/unrenote', { noteId });
            return {
              status: 'ok',
              summary: `ノート ${noteId} のリノートを解除しました。`,
              data: { noteId },
            };
          } catch (error) {
            return errorResult(
              `ノート ${noteId} のリノート解除に失敗しました: ${stringifyError(error)}`
            );
          }
        },
      },
      {
        ...highPrivilege,
        name: 'misskey_react_note',
        moduleName: this.name,
        description:
          'botアカウントで指定ノートにリアクションを付けます。master本人が絵文字と対象を明示したときだけ使ってください。',
        examples: ['このノートに👍を付けて', 'このノートに :love: を付けて'],
        parameters: {
          type: 'object',
          properties: {
            ...noteIdArgs('リアクションするノートID'),
            reaction: {
              type: 'string',
              minLength: 1,
              maxLength: MAX_EMOJI_CHARS,
              description: 'Unicode絵文字、または :custom_emoji: 形式。',
            },
          },
          required: ['noteId', 'reaction'],
        },
        risk: 'public-write',
        publicEffect: true,
        execute: async (args, ctx) => this.executeReaction(args, ctx, true),
      },
      {
        ...highPrivilege,
        name: 'misskey_unreact_note',
        moduleName: this.name,
        description:
          'botアカウントが付けたノートのリアクションを解除します。master本人が明示したときだけ使ってください。',
        examples: ['このノートのリアクションを外して'],
        parameters: {
          type: 'object',
          properties: noteIdArgs('リアクション解除するノートID'),
          required: ['noteId'],
        },
        risk: 'public-write',
        publicEffect: true,
        execute: async (args, ctx) => this.executeReaction(args, ctx, false),
      },
    ];
    const confirmableCapabilities = capabilities.map((capability) => ({
      ...capability,
      execute: (
        args: Record<string, unknown>,
        ctx: CapabilityExecutionContext
      ) =>
        this.executeWithConfirmation(capability.name, args, ctx, () =>
          capability.execute(args, ctx)
        ),
    }));
    return confirmableCapabilities.filter(
      (capability) =>
        capability.name !== 'misskey_react_note' ||
        config.aichat.tools?.misskey?.allowReaction !== false
    );
  }

  public install() {
    return {};
  }

  private async executeWithConfirmation(
    capabilityName: string,
    args: Record<string, unknown>,
    ctx: CapabilityExecutionContext,
    execute: () => Promise<CapabilityResult>
  ): Promise<CapabilityResult> {
    if (
      ctx.hasThirdPartyContext !== true ||
      ctx.isConfirmedWriteAction === true
    ) {
      return execute();
    }

    setPendingMisskeyActionConfirmation(
      ctx.msg.userId,
      ctx.msg.id,
      capabilityName,
      args
    );
    return {
      status: 'needs_confirmation',
      summary:
        `確認待ちです。${capabilityName} はまだ実行されていません。` +
        `masterに操作内容を示し、実行する場合は「${MISSKEY_ACTION_CONFIRM_TEXT}」、` +
        `止める場合は「${MISSKEY_ACTION_CANCEL_TEXT}」とだけ返信するよう案内してください。`,
      data: {
        capabilityName,
        args,
        confirmText: MISSKEY_ACTION_CONFIRM_TEXT,
        cancelText: MISSKEY_ACTION_CANCEL_TEXT,
      },
    };
  }

  private async resolveTargetUser(
    args: Record<string, unknown>,
    ctx: CapabilityExecutionContext
  ): Promise<{ user: UserDetailed } | { error: string }> {
    const target = normalizeUserTarget(args);
    if ('error' in target) return target;

    try {
      const user =
        target.kind === 'id'
          ? await ctx.ai.api<UserDetailed>('users/show', {
              userId: target.userId,
            })
          : await ctx.ai.api<UserDetailed>('users/show', {
              username: target.username,
              ...(target.host ? { host: target.host } : {}),
            });
      if (!user?.id) return { error: '対象ユーザーが見つかりませんでした。' };
      return { user };
    } catch (error) {
      return {
        error: `対象ユーザーの取得に失敗しました: ${stringifyError(error)}`,
      };
    }
  }

  private async executeFollow(
    args: Record<string, unknown>,
    ctx: CapabilityExecutionContext,
    follow: boolean
  ): Promise<CapabilityResult> {
    const denied = unverifiedMasterResult(ctx);
    if (denied) return denied;
    const resolved = await this.resolveTargetUser(args, ctx);
    if ('error' in resolved) return errorResult(resolved.error);
    const user = resolved.user;
    const display = formatTargetUser(user);
    const action = follow ? 'フォロー' : 'フォロー解除';

    if (follow && user.isFollowing === true) {
      return {
        status: 'ok',
        summary: `${display} はすでにフォロー済みです。`,
        data: { userId: user.id, alreadyFollowing: true },
      };
    }
    if (!follow && user.isFollowing === false) {
      return {
        status: 'ok',
        summary: `${display} はフォローしていません。`,
        data: { userId: user.id, alreadyUnfollowed: true },
      };
    }

    try {
      await ctx.ai.api(follow ? 'following/create' : 'following/delete', {
        userId: user.id,
      });
      return {
        status: 'ok',
        summary: `${display} を${follow ? 'フォローしました' : 'フォロー解除しました'}。`,
        data: { userId: user.id, action },
      };
    } catch (error) {
      return errorResult(
        `${display} の${action}に失敗しました: ${stringifyError(error)}`,
        { userId: user.id }
      );
    }
  }

  private async executeCreateNote(
    args: Record<string, unknown>,
    ctx: CapabilityExecutionContext
  ): Promise<CapabilityResult> {
    const denied = unverifiedMasterResult(ctx);
    if (denied) return denied;
    const text = optionalString(args, 'text');
    if (!text) return errorResult('text を指定してください。');
    const visibility = optionalString(args, 'visibility');
    const cw = optionalString(args, 'cw');
    const rawReplyId = optionalString(args, 'replyId');
    const rawRenoteId = optionalString(args, 'renoteId');
    const replyId = optionalNoteId(args, 'replyId');
    const renoteId = optionalNoteId(args, 'renoteId');
    if (rawReplyId && !replyId) {
      return errorResult(
        'replyId が不正です。ノートIDまたは /notes/... URLを指定してください。'
      );
    }
    if (rawRenoteId && !renoteId) {
      return errorResult(
        'renoteId が不正です。ノートIDまたは /notes/... URLを指定してください。'
      );
    }
    const localOnly = args.localOnly === true;

    try {
      const created = await ctx.ai.post({
        text,
        ...(visibility ? { visibility } : {}),
        ...(cw ? { cw } : {}),
        ...(replyId ? { replyId } : {}),
        ...(renoteId ? { renoteId } : {}),
        ...(localOnly ? { localOnly } : {}),
      });
      return {
        status: 'ok',
        summary: `ノート ${created.id} を作成しました。`,
        data: {
          noteId: created.id,
          visibility: created.visibility,
          replyId,
          renoteId,
          localOnly,
        },
        createdNoteIds: [created.id],
      };
    } catch (error) {
      return errorResult(`ノート作成に失敗しました: ${stringifyError(error)}`);
    }
  }

  private async ensureOwnedNote(
    noteId: string,
    ctx: CapabilityExecutionContext
  ): Promise<{ note: Note } | { error: string }> {
    try {
      const note = await ctx.ai.api<Note>('notes/show', { noteId });
      if (!note?.id) return { error: `ノート ${noteId} が見つかりません。` };
      if (note.userId !== ctx.ai.account.id) {
        return {
          error: `ノート ${noteId} はbotアカウントの投稿ではないため削除できません。`,
        };
      }
      return { note };
    } catch (error) {
      return {
        error: `ノート ${noteId} の取得に失敗しました: ${stringifyError(error)}`,
      };
    }
  }

  private async executeReaction(
    args: Record<string, unknown>,
    ctx: CapabilityExecutionContext,
    create: boolean
  ): Promise<CapabilityResult> {
    const denied = unverifiedMasterResult(ctx);
    if (denied) return denied;
    const noteId = optionalNoteId(args);
    if (!noteId) return errorResult('noteId を指定してください。');

    if (!create) {
      try {
        await ctx.ai.api('notes/reactions/delete', { noteId });
        return {
          status: 'ok',
          summary: `ノート ${noteId} のリアクションを解除しました。`,
          data: { noteId },
        };
      } catch (error) {
        return errorResult(
          `ノート ${noteId} のリアクション解除に失敗しました: ${stringifyError(error)}`
        );
      }
    }

    if (config.aichat.tools?.misskey?.allowReaction === false) {
      return {
        status: 'denied',
        summary: 'リアクションツールは設定で無効化されています。',
      };
    }
    const reaction = optionalString(args, 'reaction');
    if (!reaction) return errorResult('reaction を指定してください。');
    if (/\s/.test(reaction)) {
      return errorResult('reaction に空白は含められません。');
    }

    try {
      await ctx.ai.api('notes/reactions/create', { noteId, reaction });
      return {
        status: 'ok',
        summary: `ノート ${noteId} にリアクション ${reaction} を付けました。`,
        data: { noteId, reaction },
      };
    } catch (error) {
      return errorResult(
        `ノート ${noteId} へのリアクションに失敗しました: ${stringifyError(error)}`
      );
    }
  }
}
