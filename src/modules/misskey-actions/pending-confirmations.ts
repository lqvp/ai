export type PendingMisskeyActionConfirmationItem = {
  capabilityName: string;
  args: Record<string, unknown>;
};

export type PendingMisskeyActionConfirmation = {
  userId: string;
  sourceMessageId: string;
  /** 決定論的な確認文を投稿したノートID。ノートではこの返信だけを受け付ける。 */
  confirmationNoteId?: string;
  items: PendingMisskeyActionConfirmationItem[];
  createdAt: number;
  expiresAt: number;
};

export const MISSKEY_ACTION_CONFIRM_TEXT = '実行';
export const MISSKEY_ACTION_CANCEL_TEXT = 'キャンセル';
export const MISSKEY_ACTION_CONFIRMATION_TTL_MS = 5 * 60 * 1000;

const pendingConfirmations = new Map<
  string,
  PendingMisskeyActionConfirmation
>();

function deleteExpired(userId: string, now: number): void {
  const pending = pendingConfirmations.get(userId);
  if (pending && now >= pending.expiresAt) {
    pendingConfirmations.delete(userId);
  }
}

export function setPendingMisskeyActionConfirmation(
  userId: string,
  sourceMessageId: string,
  capabilityName: string,
  args: Record<string, unknown>,
  now = Date.now()
): PendingMisskeyActionConfirmation {
  const item: PendingMisskeyActionConfirmationItem = {
    capabilityName,
    args: structuredClone(args),
  };
  deleteExpired(userId, now);
  const existing = pendingConfirmations.get(userId);
  if (existing?.sourceMessageId === sourceMessageId) {
    existing.items.push(item);
    existing.expiresAt = now + MISSKEY_ACTION_CONFIRMATION_TTL_MS;
    return existing;
  }

  const pending: PendingMisskeyActionConfirmation = {
    userId,
    sourceMessageId,
    items: [item],
    createdAt: now,
    expiresAt: now + MISSKEY_ACTION_CONFIRMATION_TTL_MS,
  };
  pendingConfirmations.set(userId, pending);
  return pending;
}

export function getPendingMisskeyActionConfirmation(
  userId: string,
  now = Date.now()
): PendingMisskeyActionConfirmation | null {
  deleteExpired(userId, now);
  return pendingConfirmations.get(userId) ?? null;
}

export function bindPendingMisskeyActionConfirmationNote(
  userId: string,
  sourceMessageId: string,
  confirmationNoteId: string,
  now = Date.now()
): void {
  deleteExpired(userId, now);
  const pending = pendingConfirmations.get(userId);
  if (pending?.sourceMessageId !== sourceMessageId) return;
  pending.confirmationNoteId = confirmationNoteId;
}

export function consumePendingMisskeyActionConfirmation(
  userId: string,
  confirmationText: string,
  now = Date.now(),
  confirmationNoteId?: string,
  requireConfirmationNote = false
): {
  action: 'confirm' | 'cancel';
  pending: PendingMisskeyActionConfirmation;
} | null {
  deleteExpired(userId, now);
  const pending = pendingConfirmations.get(userId);
  if (!pending) return null;

  const normalized = confirmationText.trim();
  if (
    normalized !== MISSKEY_ACTION_CONFIRM_TEXT &&
    normalized !== MISSKEY_ACTION_CANCEL_TEXT
  ) {
    return null;
  }
  if (
    requireConfirmationNote &&
    (pending.confirmationNoteId == null ||
      confirmationNoteId !== pending.confirmationNoteId)
  ) {
    return null;
  }

  pendingConfirmations.delete(userId);
  return {
    action: normalized === MISSKEY_ACTION_CONFIRM_TEXT ? 'confirm' : 'cancel',
    pending,
  };
}

export function clearPendingMisskeyActionConfirmations(): void {
  pendingConfirmations.clear();
}

function displayValue(value: unknown, maxLength = 160): string {
  const normalized = String(value)
    .replace(/@/g, '＠')
    .replace(/\r?\n/g, '⏎')
    .trim();
  return normalized.length > maxLength
    ? `${normalized.slice(0, maxLength)}…`
    : normalized;
}

function userTargetLabel(args: Record<string, unknown>): string {
  if (typeof args.userId === 'string' && args.userId.trim() !== '') {
    return displayValue(args.userId);
  }
  const username =
    typeof args.username === 'string' ? args.username : '未指定ユーザー';
  const host = typeof args.host === 'string' ? args.host : undefined;
  return displayValue(host ? `${username}@${host}` : username);
}

function noteIdLabel(args: Record<string, unknown>): string {
  return displayValue(args.noteId ?? '未指定ノート');
}

function formatConfirmationItem(
  item: PendingMisskeyActionConfirmationItem
): string {
  const args = item.args;
  switch (item.capabilityName) {
    case 'misskey_follow_user':
      return `ユーザー ${userTargetLabel(args)} をフォロー`;
    case 'misskey_unfollow_user':
      return `ユーザー ${userTargetLabel(args)} のフォローを解除`;
    case 'misskey_create_note': {
      const details = [
        `本文: ${displayValue(args.text ?? '', 700)}`,
        typeof args.visibility === 'string'
          ? `公開範囲: ${displayValue(args.visibility, 30)}`
          : null,
        typeof args.cw === 'string' ? `CW: ${displayValue(args.cw, 80)}` : null,
        typeof args.replyId === 'string'
          ? `返信先: ${displayValue(args.replyId, 80)}`
          : null,
        typeof args.renoteId === 'string'
          ? `引用先: ${displayValue(args.renoteId, 80)}`
          : null,
        args.localOnly === true ? 'ローカルのみ' : null,
      ].filter((part): part is string => part != null);
      return `ノートを作成（${details.join('、')}）`;
    }
    case 'misskey_delete_note':
      return `ノート ${noteIdLabel(args)} を削除`;
    case 'misskey_renote_note':
      return `ノート ${noteIdLabel(args)} をリノート`;
    case 'misskey_unrenote_note':
      return `ノート ${noteIdLabel(args)} のリノートを解除`;
    case 'misskey_react_note':
      return `ノート ${noteIdLabel(args)} にリアクション ${displayValue(args.reaction ?? '', 80)} を付ける`;
    case 'misskey_unreact_note':
      return `ノート ${noteIdLabel(args)} のリアクションを解除`;
    default:
      return `${displayValue(item.capabilityName)} を ${displayValue(JSON.stringify(args), 500)} で実行`;
  }
}

export function formatPendingMisskeyActionConfirmation(
  pending: PendingMisskeyActionConfirmation
): string {
  const lines = pending.items.map(
    (item, index) => `${index + 1}. ${formatConfirmationItem(item)}`
  );
  return [
    '以下のMisskey操作はまだ実行されていません。',
    ...lines,
    `実行する場合は「${MISSKEY_ACTION_CONFIRM_TEXT}」、止める場合は「${MISSKEY_ACTION_CANCEL_TEXT}」とだけ返信してください。（5分以内）`,
  ].join('\n');
}
