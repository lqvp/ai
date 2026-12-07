import type { HandlerResult } from '@/ai.js';
import config from '@/config/index.js';
import type Message from '@/message.js';
import { extractLeadingMentions } from '@/utils/mentions.js';
import { type AffinityStore, normalizeAcct } from './affinity-store.js';

type UserRef = {
  id?: string;
  username?: string;
  host?: string | null;
};

const CHAT_END_COMMANDS = new Set([
  'aichat終了',
  'aichat終わり',
  'aichatやめる',
  'aichat止めて',
]);

const OPT_OUT_COMMANDS = new Set([
  'aichatオプトアウト',
  'aichat拒否',
  'aichatミュート',
]);

const OPT_IN_COMMANDS = new Set(['aichatオプトイン', 'aichat再開']);

/** 設定上の blocklist かどうかをユーザーID/acct双方で判定する。 */
export function isBlockedAichatUser(user: UserRef): boolean {
  const blocked = config.aichat?.engagement?.blockedUsers ?? [];
  if (blocked.length === 0) return false;
  const username = user.username;
  const acct = username
    ? normalizeAcct({ ...user, username }).toLowerCase()
    : '';
  return blocked.some((entry) => {
    const normalized = entry.trim().toLowerCase();
    return normalized === user.id || normalized === acct;
  });
}

export function commandTextWithoutLeadingMentions(msg: Message): string {
  if (msg.text == null) return '';
  const source = (msg.extractedText ?? msg.text).trim();
  if (msg.isChat) return source;
  return extractLeadingMentions(source).body.trim();
}

export function normalizedCommandText(msg: Message): string {
  return commandTextWithoutLeadingMentions(msg)
    .replace(/\s+/g, '')
    .toLowerCase();
}

export function isChatEndCommand(msg: Message): boolean {
  return CHAT_END_COMMANDS.has(normalizedCommandText(msg));
}

export type EngagementDeps = {
  affinityStore: AffinityStore;
  lookupFriend: (userId: string) => { love?: number } | null;
  log: (message: string) => void;
};

/** LLMを介さないユーザー自身の応答可否コマンド。 */
export async function handleEngagementCommand(
  msg: Message,
  deps: EngagementDeps
): Promise<HandlerResult | null> {
  const normalized = normalizedCommandText(msg);
  const optOut = OPT_OUT_COMMANDS.has(normalized);
  const optIn = OPT_IN_COMMANDS.has(normalized);
  if (!optOut && !optIn) return null;

  try {
    const friend = deps.lookupFriend(msg.userId);
    await deps.affinityStore.setOptedOut(msg.user, optOut, {
      initialLoveSeed: friend?.love,
    });
    await msg
      .reply(
        optOut
          ? '藍チャットからの応答を停止しました。再開する場合は「aichat再開」と送ってください。'
          : '藍チャットからの応答を再開しました。'
      )
      .catch(() => {});
  } catch (err: unknown) {
    deps.log(
      `応答可否設定の保存に失敗しました: ${err instanceof Error ? err.message : String(err)}`
    );
    await msg
      .reply('応答設定の保存に失敗しました。時間をおいて再度お試しください。')
      .catch(() => {});
  }
  return { reaction: null, immediate: true };
}

export async function shouldIgnoreBeforeLlm(
  msg: Message,
  deps: {
    isMaster: boolean;
    affinityStore: AffinityStore;
    lookupFriend: (userId: string) => { love?: number } | null;
  }
): Promise<boolean> {
  if (isBlockedAichatUser(msg.user)) return true;
  const friend = deps.lookupFriend(msg.userId);
  const entry = await deps.affinityStore.getEntry(msg.user, {
    isMaster: deps.isMaster,
    initialLoveSeed: friend?.love,
  });
  if (entry.optedOut) return true;
  if (deps.isMaster) return false;
  if (config.aichat?.affinity?.enabled === false) return false;
  return deps.affinityStore.getTier(entry.score, false) === 'ignore';
}
