import type { HandlerResult } from '@/ai.js';
import type Message from '@/message.js';
import { normalizedCommandText } from '../engagement.js';
import type { AffinityStore } from '../affinity-store.js';
import type { AichatMemoryStore } from './memory-store.js';

const CHECK_COMMANDS = new Set([
  'aichat記憶確認',
  'aichat記憶を確認',
  'aichatmemorycheck',
]);
const FORGET_REQUEST_COMMANDS = new Set([
  'aichat記憶忘れて',
  'aichat記憶を忘れて',
  'aichatmemoryforget',
]);
const FORGET_CONFIRM_COMMANDS = new Set([
  'aichat記憶を本当に忘れて',
  'aichat記憶削除実行',
  'aichatmemoryforgetconfirm',
]);
const RESUME_COMMANDS = new Set([
  'aichat記憶再開',
  'aichat記憶を再開',
  'aichatmemoryresume',
]);

async function countActiveUserEntries(
  store: AichatMemoryStore,
  userId: string
): Promise<number> {
  const now = Date.now();
  const file = await store.load();
  return file.entries.filter(
    (entry) =>
      entry.userId === userId &&
      entry.status === 'active' &&
      !entry.supersededBy &&
      (entry.expiresAt == null || entry.expiresAt > now)
  ).length;
}

/** LLMを介さない本人向け memory 確認/忘却コマンド。 */
export async function handleMemoryCommand(
  msg: Message,
  deps: {
    memoryStore?: AichatMemoryStore;
    affinityStore?: AffinityStore;
    log: (message: string) => void;
  }
): Promise<HandlerResult | null> {
  if (!deps.memoryStore) return null;
  const normalized = normalizedCommandText(msg);
  const isCheck = CHECK_COMMANDS.has(normalized);
  const isForgetRequest = FORGET_REQUEST_COMMANDS.has(normalized);
  const isForgetConfirm = FORGET_CONFIRM_COMMANDS.has(normalized);
  const isResume = RESUME_COMMANDS.has(normalized);
  if (!isCheck && !isForgetRequest && !isForgetConfirm && !isResume)
    return null;

  try {
    if (isCheck) {
      const count = await countActiveUserEntries(deps.memoryStore, msg.userId);
      await msg
        .reply(
          `現在保持しているあなたに関する記憶は ${count} 件です。忘れる場合は「aichat記憶忘れて」と送ってください。`
        )
        .catch(() => {});
      return { reaction: null, immediate: true };
    }

    if (isForgetRequest) {
      const count = await countActiveUserEntries(deps.memoryStore, msg.userId);
      await msg
        .reply(
          count === 0
            ? 'あなたに関する記憶は現在ありません。'
            : `あなたに関する記憶 ${count} 件をアーカイブし、今後の保存・参照も停止します。実行する場合は「aichat記憶を本当に忘れて」と送ってください。`
        )
        .catch(() => {});
      return { reaction: null, immediate: true };
    }

    if (isResume) {
      await deps.memoryStore.setMemoryOptOut(msg.userId, false);
      await msg
        .reply('あなたに関する記憶の保存・参照を再開しました。')
        .catch(() => {});
      return { reaction: null, immediate: true };
    }

    await deps.memoryStore.setMemoryOptOut(msg.userId, true);
    await deps.affinityStore?.clearNotes(msg.user);
    const archived = await deps.memoryStore.archiveUserEntries(msg.userId);
    await msg
      .reply(
        archived === 0
          ? 'あなたに関する記憶は現在ありません。今後の記憶保存・参照は停止しました。'
          : `あなたに関する記憶 ${archived} 件をアーカイブし、今後の記憶保存・参照を停止しました。再開する場合は「aichat記憶再開」と送ってください。`
      )
      .catch(() => {});
  } catch (err: unknown) {
    deps.log(
      `memory command failed: ${err instanceof Error ? err.message : String(err)}`
    );
    await msg
      .reply('記憶の確認・更新に失敗しました。時間をおいて再度お試しください。')
      .catch(() => {});
  }
  return { reaction: null, immediate: true };
}
