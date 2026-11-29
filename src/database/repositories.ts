import type loki from 'lokijs';
import type { FriendDoc, FriendUser } from '@/friend.js';

export type { FriendDoc };

/**
 * Userオブジェクトから永続化に必要なフィールドだけを抜き出す。
 * 完全なUserは1件数KBあり、friendsコレクションがmemory.jsonの
 * 大部分を占める原因になっていた。
 */
export function slimUser(
  user: Partial<FriendUser> & { id: string }
): FriendUser {
  return {
    id: user.id,
    username: user.username ?? '',
    ...(user.host !== undefined ? { host: user.host } : {}),
    ...(user.name !== undefined ? { name: user.name } : {}),
    ...(user.birthday !== undefined ? { birthday: user.birthday } : {}),
  };
}

export type ContextDoc = {
  isChat: boolean;
  noteId?: string;
  userId?: string;
  module: string;
  key: string | null;
  /** 永続化データ。内容は発行元モジュールが知る（境界では unknown）。 */
  data?: unknown;
};

export type TimerDoc = {
  id: string;
  module: string;
  insertedAt: number;
  delay: number;
  /** 永続化データ。内容は発行元モジュールが知る（境界では unknown）。 */
  data?: unknown;
};

export type ModuleDataDoc = {
  module: string;
  data: Record<string, any>;
};

/**
 * friends コレクションへのアクセスをまとめる。
 * `userId` の一意性はリポジトリ側で保証する。
 */
export class FriendRepository {
  constructor(private readonly collection: loki.Collection<FriendDoc>) {}

  public findById(userId: string): FriendDoc | null {
    return (this.collection.findOne({ userId }) as FriendDoc | null) ?? null;
  }

  public upsert(user: FriendDoc['user']): FriendDoc {
    const slim = slimUser(user);
    const existing = this.findById(user.id);
    if (existing) {
      // 新しい側で値が入っているフィールドだけ上書きする
      // (undefined で既存値を消さない)
      existing.user = {
        ...existing.user,
        ...Object.fromEntries(
          Object.entries(slim).filter(([, v]) => v !== undefined)
        ),
      };
      existing.lastInteractedAt = Date.now();
      this.collection.update(existing);
      return existing;
    }

    const doc: FriendDoc = {
      userId: user.id,
      user: slim,
      lastInteractedAt: Date.now(),
    };
    const inserted = this.collection.insertOne(doc) as FriendDoc | null;
    if (inserted == null) {
      throw new Error(`Failed to insert friend doc for ${user.id}`);
    }
    return inserted;
  }

  /**
   * 長期間インタラクションがなく、関係値もモジュールデータも残っていない
   * 友達ドキュメントを削除する。削除数を返す。
   *
   * 結婚済み、呼び名設定済み、親愛度が一定以上、perModulesData がある
   * ものは残す。(ユーザーの関係値や進行状態を不意に消さないため)
   */
  public removeInactiveFriends(
    inactiveSinceMs: number,
    now: number = Date.now(),
    protectedUserIds: ReadonlySet<string> = new Set()
  ): number {
    const removed: FriendDoc[] = [];
    for (const doc of this.collection.find()) {
      const last = doc.lastInteractedAt ?? now;
      if (now - last < inactiveSinceMs) continue;
      // リマインダー等の継続的な仕掛かりがあるユーザーは残す
      if (protectedUserIds.has(doc.userId)) continue;
      if (doc.married) continue;
      // ユーザーが設定した呼び名は再設定しないと復元できないため残す
      if (doc.name != null) continue;
      if ((doc.love ?? 0) >= 10) continue;
      const modulesData = doc.perModulesData as
        | Record<string, unknown>
        | undefined;
      if (modulesData != null && Object.keys(modulesData).length > 0) continue;
      removed.push(doc);
    }
    for (const doc of removed) this.collection.remove(doc);
    return removed.length;
  }

  public save(doc: FriendDoc): void {
    this.collection.update(doc);
  }

  public findByTransferCode(code: string): FriendDoc | null {
    return (
      (this.collection.findOne({
        transferCode: code,
      }) as FriendDoc | null) ?? null
    );
  }

  /** 誕生日が `MM-DD` で終わる友達を探す（Misskey の誕生日は `YYYY-MM-DD`） */
  public findBornOn(monthDay: string): FriendDoc[] {
    const pattern = new RegExp(`-${monthDay}$`);
    return this.collection.find({
      'user.birthday': { $regex: pattern },
    } as unknown as Parameters<
      loki.Collection<FriendDoc>['find']
    >[0]) as FriendDoc[];
  }

  public all(): FriendDoc[] {
    return this.collection.find();
  }
}

export class ContextRepository {
  constructor(private readonly collection: loki.Collection<ContextDoc>) {}

  public findForNote(noteId: string | null | undefined): ContextDoc | null {
    if (noteId == null) return null;
    return this.collection.findOne({
      isChat: false,
      noteId,
    }) as ContextDoc | null;
  }

  public findForChat(userId: string): ContextDoc | null {
    return this.collection.findOne({
      isChat: true,
      userId,
    }) as ContextDoc | null;
  }

  public insert(doc: ContextDoc): void {
    this.collection.insertOne(doc);
  }

  /**
   * 返信待ちコンテキストを登録する。
   *
   * 1つのノート（または1人のチャット相手）に対して待ち受けは1つだけなので、
   * 同じ宛先の古いコンテキストは置き換える。
   * 以前は重複が残り、`findOne` がどれを返すか不定だった。
   */
  public subscribe(doc: ContextDoc): void {
    if (doc.isChat) {
      if (doc.userId != null) {
        this.collection.findAndRemove({ isChat: true, userId: doc.userId });
      }
    } else if (doc.noteId != null) {
      this.collection.findAndRemove({ isChat: false, noteId: doc.noteId });
    }

    this.insert(doc);
  }

  public remove(doc: ContextDoc): void {
    this.collection.remove(doc);
  }

  public removeByKey(module: string, key: string | null): void {
    this.collection.findAndRemove({ module, key });
  }

  public removeByModule(module: string): number {
    const docs = this.collection.find({ module });
    for (const doc of docs) this.collection.remove(doc);
    return docs.length;
  }

  public findByModule(module: string): ContextDoc[] {
    return this.collection.find({ module }) as ContextDoc[];
  }

  public removeByNoteId(module: string, noteId: string): void {
    this.collection.findAndRemove({ module, isChat: false, noteId });
  }
}

export class TimerRepository {
  constructor(private readonly collection: loki.Collection<TimerDoc>) {}

  public insert(timer: TimerDoc): void {
    this.collection.insertOne(timer);
  }

  public all(): TimerDoc[] {
    return this.collection.find();
  }

  public due(now: number = Date.now()): TimerDoc[] {
    return this.collection
      .find()
      .filter((timer) => now - (timer.insertedAt + timer.delay) >= 0);
  }

  public remove(timer: TimerDoc): void {
    this.collection.remove(timer);
  }
}

export class ModuleDataRepository {
  constructor(private readonly collection: loki.Collection<ModuleDataDoc>) {}

  public findByModule(module: string): ModuleDataDoc | null {
    return (
      (this.collection.findOne({
        module,
      }) as ModuleDataDoc | null) ?? null
    );
  }

  public ensure(module: string): ModuleDataDoc {
    const existing = this.findByModule(module);
    if (existing) return existing;

    const inserted = this.collection.insertOne({
      module,
      data: {},
    }) as ModuleDataDoc | null;

    if (inserted == null) {
      throw new Error(`Failed to insert module data for ${module}`);
    }
    return inserted;
  }

  public save(doc: ModuleDataDoc): void {
    this.collection.update(doc);
  }
}

export type Repositories = {
  friends: FriendRepository;
  contexts: ContextRepository;
  timers: TimerRepository;
  moduleData: ModuleDataRepository;
};
