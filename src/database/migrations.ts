import type loki from 'lokijs';
import type { Meta } from '@/ai.js';
import {
  slimUser,
  type ContextDoc,
  type FriendDoc,
  type ModuleDataDoc,
  type TimerDoc,
} from './repositories.js';

/**
 * `memory.json` のスキーマ版。
 *
 * - v1: 初版（暗黙。meta.schemaVersion なし）
 * - v2: friends.userId / moduleData.module / contexts の重複を一意化
 * - v3: update-checker の永続タイマー多重化を解消
 * - v4: friends.user を必要フィールドだけに縮小し lastInteractedAt を付与
 *
 * 形を変えるときはこの値を上げ、`migrate()` に変換を足す。
 */
export const CURRENT_SCHEMA_VERSION = 4;

export type MigrationContext = {
  meta: Meta;
  collections: {
    contexts: loki.Collection<ContextDoc>;
    friends: loki.Collection<FriendDoc>;
    moduleData: loki.Collection<ModuleDataDoc>;
    timers: loki.Collection<TimerDoc>;
  };
  log: (message: string) => void;
};

/**
 * 指定フィールドが重複しているドキュメントを1件だけ残す。
 * 残すのは最初に見つかったもの（＝古い方）。
 */
export function dedupeByField<T extends object>(
  collection: loki.Collection<T>,
  field: keyof T & string,
  log: (message: string) => void
): number {
  const seen = new Set<string>();
  const duplicates: T[] = [];

  for (const doc of collection.find()) {
    const key = String(doc[field]);
    if (seen.has(key)) {
      duplicates.push(doc);
    } else {
      seen.add(key);
    }
  }

  for (const doc of duplicates) collection.remove(doc);

  if (duplicates.length > 0) {
    log(
      `Removed ${duplicates.length} duplicate document(s) from ${collection.name}.${field}`
    );
  }

  return duplicates.length;
}

/**
 * contexts は「ノートID」または「チャット相手のユーザーID」で一意。
 */
export function dedupeContexts(
  collection: loki.Collection<ContextDoc>,
  log: (message: string) => void
): number {
  const seen = new Set<string>();
  const duplicates: ContextDoc[] = [];

  for (const doc of collection.find()) {
    const key = doc.isChat ? `chat:${doc.userId}` : `note:${doc.noteId}`;
    if (seen.has(key)) {
      duplicates.push(doc);
    } else {
      seen.add(key);
    }
  }

  for (const doc of duplicates) collection.remove(doc);

  if (duplicates.length > 0) {
    log(`Removed ${duplicates.length} duplicate context(s)`);
  }

  return duplicates.length;
}

export function removeTimersForModule(
  collection: loki.Collection<TimerDoc>,
  module: string,
  log: (message: string) => void
): number {
  const timers = collection.find({ module });
  for (const timer of timers) collection.remove(timer);

  if (timers.length > 0) {
    log(`Removed ${timers.length} persisted timer(s) for ${module}`);
  }

  return timers.length;
}

/**
 * friends.user を必要フィールドだけに縮小し、lastInteractedAt を補う。
 * 既存レコードにはインタラクション時刻の記録がないため現在時刻を入れ、
 * retention で即削除されないようにする。
 */
export function slimFriendUsers(
  collection: loki.Collection<FriendDoc>,
  log: (message: string) => void
): number {
  let slimmed = 0;
  for (const doc of collection.find()) {
    if (doc.user == null || doc.user.id == null) continue;
    const slim = slimUser(
      doc.user as Partial<FriendDoc['user']> & { id: string }
    );
    const hadExtra = Object.keys(slim).length !== Object.keys(doc.user).length;
    doc.user = slim;
    if (doc.lastInteractedAt == null) {
      doc.lastInteractedAt = Date.now();
    }
    collection.update(doc);
    if (hadExtra) slimmed++;
  }

  if (slimmed > 0) {
    log(`Slimmed ${slimmed} friend user document(s)`);
  }

  return slimmed;
}

/**
 * スキーマを最新版に合わせる。何もせず終わった場合は false を返す。
 */
export function migrate(context: MigrationContext): boolean {
  const from = context.meta.schemaVersion ?? 1;
  if (from >= CURRENT_SCHEMA_VERSION) return false;

  context.log(
    `Migrating the memory: schema v${from} -> v${CURRENT_SCHEMA_VERSION}`
  );

  if (from < 2) {
    // v1 -> v2: 重複ドキュメントの掃除
    dedupeByField(context.collections.friends, 'userId', context.log);
    dedupeByField(context.collections.moduleData, 'module', context.log);
    dedupeContexts(context.collections.contexts, context.log);
  }

  if (from < 3) {
    // v2 -> v3: update-checker は永続タイマーを使わなくなったため、
    // 過去の再起動で増殖したスケジュールを一度だけ掃除する。
    removeTimersForModule(
      context.collections.timers,
      'update-checker',
      context.log
    );
  }

  if (from < 4) {
    // v3 -> v4: friends.user は id/username/host/name/birthday だけを
    // 使うため、memory.json 肥大化の主因だった余分なフィールドを落とす。
    slimFriendUsers(context.collections.friends, context.log);
  }

  context.meta.schemaVersion = CURRENT_SCHEMA_VERSION;
  return true;
}
