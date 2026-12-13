import { randomUUID } from 'node:crypto';
import config from '@/config/index.js';
import type { ContextRepository } from '@/database/repositories.js';
import type Message from '@/message.js';
import { normalizeAcct } from './affinity-store.js';
import { MINUTES_TO_MS, TIMEOUT_TIME } from './constants.js';
import type {
  AiChatHist,
  ChatHistoryRepository,
} from './history-repository.js';
import type { WanderStore } from './wander-store.js';

export type SessionLifecycleDeps = {
  moduleName: string;
  history: ChatHistoryRepository;
  contexts: ContextRepository;
  wanderStore: WanderStore;
  unsubscribeReply: (key: string | null) => void;
  onSessionExpired?: (session: AiChatHist) => void;
  log: (message: string) => void;
};

export type ReplySessionResolution =
  | {
      status: 'ok';
      session: AiChatHist;
      isBranch: boolean;
      isUserNoteReply: boolean;
      isOldTurnReply: boolean;
    }
  | { status: 'snapshot_missing'; replyTargetId: string };

/**
 * 会話セッションの並行直列化・重複到着ガード・孤立/期限切れ掃除・返信分岐を担う。
 */
export class SessionLifecycleManager {
  /** セッション単位の並行ターン直列化 */
  private readonly sessionLocks = new Map<string, Promise<void>>();
  /** 同一ノートの重複到着ガード */
  private readonly inFlightNoteIds = new Set<string>();

  constructor(private readonly deps: SessionLifecycleDeps) {}

  public async runIfNotInFlight<T>(
    noteId: string,
    duplicateResult: T,
    task: () => Promise<T>
  ): Promise<T> {
    if (this.inFlightNoteIds.has(noteId)) {
      return duplicateResult;
    }
    this.inFlightNoteIds.add(noteId);
    try {
      return await task();
    } finally {
      this.inFlightNoteIds.delete(noteId);
    }
  }

  public async runWithSessionLock<T>(
    lockKey: string,
    task: () => Promise<T>
  ): Promise<T> {
    const prev = this.sessionLocks.get(lockKey) ?? Promise.resolve();
    let release!: () => void;
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chain = prev.then(
      () => nextLock,
      () => nextLock
    );
    this.sessionLocks.set(lockKey, chain);
    await prev.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (this.sessionLocks.get(lockKey) === chain) {
        this.sessionLocks.delete(lockKey);
      }
    }
  }

  /** このセッションで実行中または待機中のターンがあるか */
  public hasActiveOrQueuedTurn(lockKey: string): boolean {
    return this.sessionLocks.has(lockKey);
  }

  public unsubscribeSession(
    session: Pick<AiChatHist, 'sessionId'>,
    key?: string | null
  ): void {
    if (key != null) this.deps.unsubscribeReply(key);
    if (session.sessionId && session.sessionId !== key) {
      this.deps.unsubscribeReply(session.sessionId);
    }
  }

  public findContextSession(
    sessionId: string | undefined,
    msg: Message
  ): AiChatHist | null {
    const bySession = sessionId
      ? this.deps.history.findBySessionId(sessionId)
      : null;
    if (bySession) return bySession;

    if (msg.isChat) {
      return this.deps.history.findChat(msg.userId);
    }
    return msg.replyId ? this.deps.history.findByPostId(msg.replyId) : null;
  }

  public resolveReplySession(
    exist: AiChatHist,
    msg: Message,
    options: { preferLinearContinuation?: boolean } = {}
  ): ReplySessionResolution {
    // ノート上で別ユーザーからの返信、または古いbot返信ターンへの返信が来た場合は新セッションへ分岐する。
    // 履歴長ではなく返信先ノートIDに紐付けたスナップショットを使い、履歴上限到達後の取り違えを防ぐ。
    // 一方、ユーザーノートへの返信はスレッド上の連続入力なので、古いターン分岐ではなく最新履歴の継続として扱う。
    const replyTargetId = !msg.isChat ? (msg.replyId ?? null) : null;
    const latestPostId = exist.latestPostId ?? exist.postId;
    const botReplyTargetIds = new Set(
      [
        exist.latestPostId,
        exist.postId,
        ...Object.keys(exist.historySnapshots ?? {}),
      ].filter((id): id is string => typeof id === 'string')
    );
    const isBotReplyTarget = Boolean(
      replyTargetId && botReplyTargetIds.has(replyTargetId)
    );
    const isUserNoteReply = Boolean(replyTargetId && !isBotReplyTarget);
    const isDifferentUser =
      exist.ownerUserId != null && exist.ownerUserId !== msg.userId;
    const isOldTurnReply = Boolean(
      isBotReplyTarget && replyTargetId && replyTargetId !== latestPostId
    );
    const preferLinearContinuation = Boolean(
      options.preferLinearContinuation && !isDifferentUser
    );
    const isBranch = Boolean(
      replyTargetId &&
      (isDifferentUser || (isOldTurnReply && !preferLinearContinuation))
    );

    if (!exist.fromMention && exist.ownerUserId === msg.userId) {
      // 古いターンへ返信して分岐する場合も、元セッションの無反応判定を残さない。
      exist.ownerResponded = true;
    }

    let targetSession = exist;
    if (isBranch && replyTargetId) {
      const snapshot = exist.historySnapshots?.[replyTargetId];
      const baseHistory = isBotReplyTarget
        ? (snapshot ??
          (replyTargetId === latestPostId ? exist.history : undefined))
        : exist.history;
      if (!baseHistory) {
        this.deps.log(
          `返信先ターン(${replyTargetId})の履歴スナップショットが保持範囲外のため分岐しません`
        );
        this.deps.contexts.removeByNoteId(this.deps.moduleName, replyTargetId);
        return { status: 'snapshot_missing', replyTargetId };
      }

      targetSession = {
        ...exist,
        sessionId: randomUUID(),
        postIds: [],
        ownerUserId: msg.userId,
        ownerAcct: normalizeAcct(msg.user),
        ownerResponded: exist.ownerUserId === msg.userId ? true : false,
        followUpUsed: false,
        history: baseHistory.map((item) => ({ ...item })),
        historySnapshots: {},
      };
    }

    if (
      !targetSession.fromMention &&
      targetSession.ownerUserId === msg.userId
    ) {
      targetSession.ownerResponded = true;
    }

    return {
      status: 'ok',
      session: targetSession,
      isBranch,
      isUserNoteReply,
      isOldTurnReply,
    };
  }

  public sweepOrphanContexts(): void {
    const contexts = this.deps.contexts.findByModule(this.deps.moduleName);
    let cleaned = 0;
    for (const ctx of contexts) {
      const dataSessionId = (ctx.data as { sessionId?: string } | undefined)
        ?.sessionId;
      const sessionId = dataSessionId ?? ctx.key;
      const hasSession =
        (sessionId != null &&
          this.deps.history.findBySessionId(sessionId) != null) ||
        (ctx.isChat &&
          ctx.userId != null &&
          this.deps.history.findChat(ctx.userId) != null) ||
        (!ctx.isChat &&
          ctx.noteId != null &&
          this.deps.history.findByPostId(ctx.noteId) != null);
      if (!hasSession) {
        this.deps.contexts.remove(ctx);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      this.deps.log(`孤立したコンテキスト ${cleaned} 件を掃除しました`);
    }
  }

  public sweepExpiredSessions(nowMs = Date.now()): void {
    const expired = this.deps.history.findExpired(nowMs);
    for (const doc of expired) {
      if (!doc.fromMention && doc.ownerAcct && doc.ownerResponded !== true) {
        const backoffMs =
          (config.aichat?.engagement?.noResponseBackoffMinutes ?? 720) *
          MINUTES_TO_MS;
        void this.deps.wanderStore
          .recordNoResponse(doc.ownerAcct, nowMs + backoffMs, nowMs)
          .catch((err: unknown) => {
            this.deps.log(
              `無反応バックオフ保存エラー: ${err instanceof Error ? err.message : String(err)}`
            );
          });
      }
      const key = doc.sessionId ?? doc.postId;
      this.deps.onSessionExpired?.({ ...doc });
      this.deps.unsubscribeReply(key);
      if (doc.postIds) {
        for (const id of doc.postIds) {
          this.deps.contexts.removeByNoteId(this.deps.moduleName, id);
        }
      }
      this.deps.history.remove(doc);
    }
  }

  /**
   * アップグレード前に永続化されていた旧 timers レコードを安全にドレインする。
   * 進行中セッションの有効期限内であれば削除せず無視する。
   */
  public handleLegacyTimeout(data: unknown): void {
    const { isChat, userId, id } = (data ?? {}) as {
      isChat?: boolean;
      userId?: string;
      id?: string;
    };
    const exist =
      isChat && userId
        ? this.deps.history.findChat(userId)
        : id
          ? this.deps.history.findByPostId(id)
          : null;

    if (!exist) return;
    const expiresAt = exist.expiresAt ?? exist.createdAt + TIMEOUT_TIME;
    if (Date.now() < expiresAt) return;

    this.deps.unsubscribeReply(exist.sessionId ?? exist.postId);
    this.deps.history.remove(exist);
  }
}
