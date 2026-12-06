import type loki from 'lokijs';
import { TIMEOUT_TIME } from './constants.js';
import type { Base64File, ChatHistoryItem, TimelineContext } from './types.js';

/**
 * AIチャットの会話セッション履歴。
 * セッションID単位で継続状態と期限(expiresAt)を管理する。
 */
export type AiChatHist = {
  sessionId?: string;
  postId: string;
  latestPostId?: string;
  postIds?: string[];
  createdAt: number;
  updatedAt?: number;
  expiresAt?: number;
  type: string;
  api?: string;
  history?: ChatHistoryItem[];
  /** 履歴 trimming で失われた分も含む累積履歴件数 */
  historyEntryCount?: number;
  /** 各返信ノート投稿時点の履歴スナップショット（古いターンへの分岐用） */
  historySnapshots?: Record<string, ChatHistoryItem[]>;
  friendName?: string;
  originalNoteId?: string;
  fromMention: boolean;
  isFallbackMention?: boolean;
  grounding?: boolean;
  youtubeUrls?: string[];
  isChat?: boolean;
  /** このセッションに混入した最も限定されたノート公開範囲 */
  visibility?: string;
  chatUserId?: string;
  ownerUserId?: string;
  ownerAcct?: string;
  /** bot起点セッションでオーナーの本文返信を観測済みか */
  ownerResponded?: boolean;
  followUpUsed?: boolean;
  timelineContext?: TimelineContext;
  quotedFiles?: Base64File[];
};

type PostIdIndexState = {
  docsByPostId: Map<string, AiChatHist[]>;
  indexedPostIds: WeakMap<object, Set<string>>;
  documentOrders: WeakMap<object, number>;
  nextDocumentOrder: number;
  initialized: boolean;
};

const postIdIndexes = new WeakMap<
  loki.Collection<AiChatHist>,
  PostIdIndexState
>();

function createPostIdIndexState(): PostIdIndexState {
  return {
    docsByPostId: new Map(),
    indexedPostIds: new WeakMap(),
    documentOrders: new WeakMap(),
    nextDocumentOrder: 0,
    initialized: false,
  };
}

/**
 * `aichatHist` コレクションへのアクセスをまとめる。
 */
export class ChatHistoryRepository {
  private readonly postIdIndex: PostIdIndexState;

  constructor(private readonly collection: loki.Collection<AiChatHist>) {
    let index = postIdIndexes.get(collection);
    if (!index) {
      index = createPostIdIndexState();
      postIdIndexes.set(collection, index);
    }
    this.postIdIndex = index;

    if (!index.initialized) {
      for (const doc of this.collection.find() as AiChatHist[]) {
        this.addDocumentToPostIdIndex(doc);
      }
      index.initialized = true;
    }
  }

  private documentOrder(doc: AiChatHist): number {
    let order = this.postIdIndex.documentOrders.get(doc);
    if (order == null) {
      order = this.postIdIndex.nextDocumentOrder;
      this.postIdIndex.nextDocumentOrder += 1;
      this.postIdIndex.documentOrders.set(doc, order);
    }
    return order;
  }

  private addDocumentToPostIdIndex(doc: AiChatHist): void {
    this.documentOrder(doc);
    const indexedIds =
      this.postIdIndex.indexedPostIds.get(doc) ?? new Set<string>();

    for (const postId of new Set(doc.postIds ?? [])) {
      if (indexedIds.has(postId)) continue;
      const docs = this.postIdIndex.docsByPostId.get(postId) ?? [];
      if (!docs.includes(doc)) {
        const insertAt = docs.findIndex(
          (existing) => this.documentOrder(existing) > this.documentOrder(doc)
        );
        if (insertAt === -1) {
          docs.push(doc);
        } else {
          docs.splice(insertAt, 0, doc);
        }
      }
      this.postIdIndex.docsByPostId.set(postId, docs);
      indexedIds.add(postId);
    }

    this.postIdIndex.indexedPostIds.set(doc, indexedIds);
  }

  private removeDocumentFromPostIdIndex(doc: AiChatHist): void {
    const indexedIds = this.postIdIndex.indexedPostIds.get(doc);
    if (indexedIds) {
      for (const postId of indexedIds) {
        const docs = this.postIdIndex.docsByPostId.get(postId);
        if (!docs) continue;
        const nextDocs = docs.filter((existing) => existing !== doc);
        if (nextDocs.length === 0) {
          this.postIdIndex.docsByPostId.delete(postId);
        } else {
          this.postIdIndex.docsByPostId.set(postId, nextDocs);
        }
      }
      indexedIds.clear();
      return;
    }

    // テストや退避コードが複製オブジェクトを渡した場合に備え、$loki 一致でも外す。
    const lokiId = (doc as { $loki?: number }).$loki;
    if (lokiId == null) return;
    for (const [postId, docs] of this.postIdIndex.docsByPostId) {
      const nextDocs = docs.filter(
        (existing) => (existing as { $loki?: number }).$loki !== lokiId
      );
      if (nextDocs.length === docs.length) continue;
      if (nextDocs.length === 0) {
        this.postIdIndex.docsByPostId.delete(postId);
      } else {
        this.postIdIndex.docsByPostId.set(postId, nextDocs);
      }
    }
  }

  private reindexDocumentPostIds(doc: AiChatHist): void {
    this.removeDocumentFromPostIdIndex(doc);
    this.addDocumentToPostIdIndex(doc);
  }

  public findBySessionId(sessionId: string): AiChatHist | null {
    return (
      (this.collection.findOne({ sessionId }) as AiChatHist | null) ?? null
    );
  }

  /** ノートIDで引く（最新投稿またはスライディングウィンドウ内） */
  public findByPostId(postId: string): AiChatHist | null {
    const direct = this.collection.findOne({ postId }) as AiChatHist | null;
    if (direct) return direct;
    return this.postIdIndex.docsByPostId.get(postId)?.[0] ?? null;
  }

  /** 複数のノートIDのうち、履歴に存在するものを1件返す */
  public findAnyByPostIds(postIds: readonly string[]): AiChatHist | null {
    for (const postId of postIds) {
      const found = this.findByPostId(postId);
      if (found) return found;
    }
    return null;
  }

  /** 元ノートID（藍が返信した相手）で引く */
  public findByOriginalNoteId(noteId: string): AiChatHist | null {
    return (
      (this.collection.findOne({
        originalNoteId: noteId,
      }) as AiChatHist | null) ?? null
    );
  }

  /** チャット（ダイレクトメッセージ）の継続中の会話を引く */
  public findChat(chatUserId: string): AiChatHist | null {
    return (
      (this.collection.findOne({
        isChat: true,
        chatUserId,
      }) as AiChatHist | null) ?? null
    );
  }

  public findExpired(now: number = Date.now()): AiChatHist[] {
    return this.all().filter((doc) => {
      const expiresAt = doc.expiresAt ?? doc.createdAt + TIMEOUT_TIME;
      return now >= expiresAt;
    });
  }

  public all(): AiChatHist[] {
    return this.collection.find() as AiChatHist[];
  }

  public insert(record: AiChatHist): void {
    // 分岐セッションは元レコードの展開から作られることがある。
    // LokiJS の内部識別子を引き継ぐと新規 insert を拒否されるため除去する。
    const clean = { ...record } as AiChatHist & {
      $loki?: number;
      meta?: unknown;
    };
    delete clean.$loki;
    delete clean.meta;
    const inserted = this.collection.insertOne(clean) ?? clean;
    this.addDocumentToPostIdIndex(inserted as AiChatHist);
  }

  public update(record: AiChatHist): void {
    if ((record as { $loki?: number }).$loki != null) {
      this.collection.update(record);
      this.reindexDocumentPostIds(record);
      return;
    }
    const existing = record.sessionId
      ? this.findBySessionId(record.sessionId)
      : null;
    if (existing) {
      Object.assign(existing, record);
      this.collection.update(existing);
      this.reindexDocumentPostIds(existing);
      return;
    }
    const inserted = this.collection.insertOne(record) ?? record;
    this.addDocumentToPostIdIndex(inserted as AiChatHist);
  }

  public remove(record: AiChatHist): void {
    this.removeDocumentFromPostIdIndex(record);
    this.collection.remove(record);
  }
}
