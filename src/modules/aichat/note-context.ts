import type APIClient from '@/api/APIClient.js';
import type Message from '@/message.js';
import type { Note } from '@/misskey/types.js';
import { fetchNoteFiles } from '@/services/media.js';
import type {
  AiChatHist,
  ChatHistoryRepository,
} from './history-repository.js';
import type { Base64File, ChatHistoryItem, TimelineContext } from './types.js';

const RESTRICTED_VISIBILITIES = new Set(['specified', 'followers']);
const REPLY_CHAIN_CONTEXT_LIMIT = 8;
const USER_RECENT_CONTEXT_LIMIT = 5;

function asNoteArray(value: unknown): Note[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (note): note is Note => note != null && typeof note === 'object'
  );
}

function contextNoteText(note: Note | undefined): string | null {
  if (!note) return null;
  if (
    note.localOnly === true ||
    (note.visibility && RESTRICTED_VISIBILITIES.has(note.visibility))
  ) {
    return null;
  }
  if (typeof note.text !== 'string' || note.text.trim() === '') return null;
  return note.text.replace(/\s+/g, ' ').trim().slice(0, 500);
}

export function buildReplyChainContext(
  conversationNotes: Note[],
  replyTarget: Note | undefined,
  currentNoteId: string,
  limit = REPLY_CHAIN_CONTEXT_LIMIT
): { text: string; userId: string }[] {
  // notes/conversation は指定ノート自身を返さず、近い祖先から古い順に返す。
  // 古い順へ並べ直し、直接の返信先を必ず末尾（最新）へ追加する。
  const chainNotes = [...conversationNotes].reverse();
  if (replyTarget != null) chainNotes.push(replyTarget);
  const seenChainNoteIds = new Set<string>();
  const uniqueChainNotes = chainNotes.filter((note) => {
    if (seenChainNoteIds.has(note.id)) return false;
    seenChainNoteIds.add(note.id);
    return true;
  });

  return uniqueChainNotes
    .filter((note) => note.id !== currentNoteId)
    .map((note) => {
      const text = contextNoteText(note);
      return text == null ? null : { text, userId: note.userId };
    })
    .filter((note): note is { text: string; userId: string } => note != null)
    .slice(-limit);
}

export async function fetchInitialTimelineContext(
  api: APIClient['api'],
  msg: Message,
  log: (message: string) => void
): Promise<TimelineContext | undefined> {
  if (msg.isChat) return undefined;

  const [replyTargetResult, conversationResult, userNotesResult] =
    await Promise.allSettled([
      msg.replyId
        ? api<Note | undefined>('notes/show', {
            noteId: msg.replyId,
          })
        : Promise.resolve(undefined),
      msg.replyId
        ? api<Note[] | undefined>('notes/conversation', {
            noteId: msg.replyId,
            limit: REPLY_CHAIN_CONTEXT_LIMIT,
          })
        : Promise.resolve(undefined),
      api<Note[] | undefined>('users/notes', {
        userId: msg.userId,
        limit: USER_RECENT_CONTEXT_LIMIT + 1,
        withReplies: true,
      }),
    ]);

  if (replyTargetResult.status === 'rejected') {
    log(
      `返信先ノートの取得に失敗しました: ${String(replyTargetResult.reason)}`
    );
  }
  if (conversationResult.status === 'rejected') {
    log(
      `返信チェーン文脈の取得に失敗しました: ${String(conversationResult.reason)}`
    );
  }
  if (userNotesResult.status === 'rejected') {
    log(
      `相手の最近ノート取得に失敗しました: ${String(userNotesResult.reason)}`
    );
  }

  const conversationNotes =
    conversationResult.status === 'fulfilled'
      ? asNoteArray(conversationResult.value)
      : [];
  const userNotes =
    userNotesResult.status === 'fulfilled'
      ? asNoteArray(userNotesResult.value)
      : [];
  const replyTarget =
    replyTargetResult.status === 'fulfilled'
      ? replyTargetResult.value
      : undefined;

  const replyChain = buildReplyChainContext(
    conversationNotes,
    replyTarget,
    msg.id
  );

  const userRecent = userNotes
    .filter((note) => note.id !== msg.id && note.userId === msg.userId)
    .map((note) => contextNoteText(note))
    .filter((text): text is string => text != null)
    .slice(0, USER_RECENT_CONTEXT_LIMIT)
    .map((text) => ({ text }));

  if (replyChain.length === 0 && userRecent.length === 0) return undefined;
  return {
    ...(replyChain.length > 0 ? { replyChain } : {}),
    ...(userRecent.length > 0 ? { userRecent } : {}),
  };
}

export type QuotedNoteContext = {
  historyItem?: ChatHistoryItem;
  quotedFiles?: Base64File[];
};

export async function fetchQuotedNoteContext(
  api: APIClient['api'],
  quoteId: string,
  log: (message: string) => void
): Promise<QuotedNoteContext> {
  const result: QuotedNoteContext = {};
  try {
    const quotedNote = await api<Partial<{ text: string; visibility: string }>>(
      'notes/show',
      {
        noteId: quoteId,
      }
    );
    if (
      quotedNote.visibility &&
      RESTRICTED_VISIBILITIES.has(quotedNote.visibility)
    ) {
      log(
        `限定公開の引用元ノート(${quoteId})は情報漏えい防止のためスキップします`
      );
      return {};
    }

    if (quotedNote.text) {
      result.historyItem = {
        role: 'user',
        content:
          'ユーザーが与えた前情報である、引用された文章: ' + quotedNote.text,
        contextOnly: true,
      };
    }
    result.quotedFiles = await fetchNoteFiles(api, quoteId, {
      includeUrl: true,
      log,
    });
    return result;
  } catch (err: unknown) {
    log(
      `引用元ノートの取得に失敗しました: ${err instanceof Error ? err.message : String(err)}`
    );
    return result;
  }
}

export async function findExistingHistoryInChain(
  api: APIClient['api'],
  history: ChatHistoryRepository,
  noteId: string,
  endpoint: 'notes/conversation' | 'notes/children'
): Promise<AiChatHist | null> {
  const data = await api<Note[] | undefined>(endpoint, { noteId });
  if (data == undefined) return null;
  return history.findAnyByPostIds(data.map((message) => message.id));
}
