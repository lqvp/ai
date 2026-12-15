import { randomUUID } from 'node:crypto';
import type 藍 from '@/ai.js';
import config from '@/config/index.js';
import type Friend from '@/friend.js';
import type Message from '@/message.js';
import type { User } from '@/misskey/types.js';
import serifs from '@/serifs.js';
import { fetchNoteFiles } from '@/services/media.js';
import { containsMfmSyntax, plain } from '@/utils/mfm.js';
import { bindPendingMisskeyActionConfirmationNote } from '../misskey-actions/pending-confirmations.js';
import { DEFAULTS, GROUNDING_TARGET, TIMEOUT_TIME } from './constants.js';
import {
  computeSafeReplyVisibility,
  evaluateConversationHorizon,
} from './conversation-horizon.js';
import type {
  AiChatHist,
  ChatHistoryRepository,
} from './history-repository.js';
import { resolveOpenaiSettings } from './openai-settings.js';
import { sanitizeFriendName } from './prompt-builder.js';
import type { GenTextRuntimeOptions } from './providers/types.js';
import { isAbortLikeError, verifyParentNoteExists } from './turn-controller.js';
import type { AiChat, Base64File, ProviderDetailedResponse } from './types.js';
import {
  extractUrls,
  isYoutubeUrl,
  normalizeYoutubeUrl,
} from './url-context.js';

export type GenerateTextDetailed = (
  aiChat: AiChat,
  files: Base64File[],
  msg?: Message,
  runtimeOptions?: GenTextRuntimeOptions
) => Promise<ProviderDetailedResponse>;

const EMPTY_MENTION_INVOCATION_TEXT =
  '（ユーザーがメンションだけで呼び出しました）';

export type ChatHandlerDeps = {
  ai: 藍;
  moduleName: string;
  history: ChatHistoryRepository;
  log: (message: string) => void;
  genTextDetailed: GenerateTextDetailed;
  subscribeReply: (
    key: string,
    isChat: boolean,
    id: string,
    data?: unknown
  ) => void;
  removeOldNoteContext?: (noteId: string) => void;
  later: (ms: number, task: () => unknown) => void;
  buildPlaybookText?: () => Promise<string>;
  buildAffinityContext?: (user: User, isMaster: boolean) => Promise<string>;
  buildMemoryContext?: (
    user: User,
    queryText: string,
    options: { includePrivate: boolean }
  ) => Promise<string>;
  now?: () => number;
};

export type ChatHandleResult =
  | { status: 'replied'; userText: string; isMaster: boolean }
  | { status: 'react_only'; userText: string; isMaster: boolean }
  | { status: 'ignored'; userText: string; isMaster: boolean }
  | { status: 'aborted' }
  | { status: 'parent_deleted' }
  | { status: 'failed' };

export type ChatHandleOptions = {
  /** LLMにだけ見せる、このターンの配送経路に関する補足 */
  turnNotice?: string;
  /** 連投合流時の連結済みユーザー発言テキスト */
  mergedText?: string;
  /** Read-only生成区間の中断用 AbortSignal */
  abortSignal?: AbortSignal;
  /** ツール呼び出し開始時のコールバック（思考中リアクション切替用） */
  onToolCallStart?: (toolName: string) => void;
  /** 副作用ツールや投稿開始時のコミット遷移コールバック */
  onCommitting?: () => void;
};

const MAX_ACTIVE_POST_IDS = 3;

function visibilityRank(visibility: string | undefined): number {
  switch (visibility) {
    case 'public':
      return 0;
    case 'home':
      return 1;
    case 'followers':
      return 2;
    default:
      return 3;
  }
}

function mergeRestrictiveVisibility(
  current: string | undefined,
  incoming: string | undefined
): string {
  if (current == null) return incoming ?? 'specified';
  return visibilityRank(incoming) > visibilityRank(current)
    ? (incoming ?? 'specified')
    : current;
}

function cloneHistoryItems<T extends { role: string; content: string }>(
  items: T[]
): T[] {
  return items.map((item) => ({ ...item }));
}

/**
 * メンション / リプライ / チャット1件に対する返信生成〜投稿〜履歴コミットを担当する。
 */
export class ChatHandler {
  private readonly now: () => number;

  constructor(private readonly deps: ChatHandlerDeps) {
    this.now = deps.now ?? (() => Date.now());
  }

  public async handle(
    exist: AiChatHist,
    msg: Message,
    options: ChatHandleOptions = {}
  ): Promise<ChatHandleResult> {
    const { ai, history, log } = this.deps;

    const explicitlyDisabledChat = config.aichat.chat?.enabled === false;
    if (exist.fromMention && explicitlyDisabledChat) {
      log('チャット機能が無効のためメンションをスキップします');
      return { status: 'failed' };
    }

    const isMaster = ai.relationship.isMaster(msg.user);
    const webToolsPermitted =
      isMaster || config.aichat?.allowNonMasterWebTools === true;

    const prompt = config.aichat.chat?.prompt ?? '';

    if (webToolsPermitted && msg.includes([GROUNDING_TARGET])) {
      exist.grounding = true;
    }
    if (
      webToolsPermitted &&
      exist.fromMention &&
      config.aichat.chat?.webSearch
    ) {
      exist.grounding = true;
    }
    if (!webToolsPermitted) {
      exist.grounding = false;
    }
    const webToolsEnabled = webToolsPermitted && exist.grounding === true;

    // 先に添付ファイルを取得することで、テキスト無しの画像のみ投稿にも対応する
    const base64Files: Base64File[] = msg.isChat
      ? []
      : await fetchNoteFiles(ai.api, msg.id, { log });

    if (exist.quotedFiles && exist.quotedFiles.length > 0) {
      log(`Adding ${exist.quotedFiles.length} quoted files to context`);
      base64Files.push(...exist.quotedFiles);
    }

    exist.visibility = mergeRestrictiveVisibility(
      exist.visibility,
      msg.isChat ? 'specified' : msg.visibility
    );

    const rawExtracted = options.mergedText ?? msg.extractedText ?? '';
    const question = rawExtracted
      .replace(new RegExp(this.deps.moduleName, 'i'), '')
      .replace(GROUNDING_TARGET, '')
      .trim();

    if (question.length === 0 && base64Files.length === 0 && msg.hasFiles) {
      return { status: 'failed' };
    }

    const isEmptyMentionInvocation =
      question.length === 0 && base64Files.length === 0;
    const modelQuestion =
      question.length > 0
        ? question
        : base64Files.length > 0
          ? '(添付画像のみ)'
          : EMPTY_MENTION_INVOCATION_TEXT;

    const youtubeUrls: string[] = [...(exist.youtubeUrls ?? [])];
    if (webToolsEnabled) {
      for (const url of extractUrls(question)) {
        if (isYoutubeUrl(url)) {
          const normalizedUrl = normalizeYoutubeUrl(url, log);
          if (!youtubeUrls.includes(normalizedUrl)) {
            youtubeUrls.push(normalizedUrl);
          }
        }
      }
    }

    const friend: Friend | null = ai.lookupFriend(msg.userId);
    let rawFriendName: string;
    if (friend != null && friend.name != null) {
      rawFriendName = friend.name;
    } else if (msg.user.name) {
      rawFriendName = msg.user.name;
    } else {
      rawFriendName = msg.user.username;
    }
    const safeFriendName = sanitizeFriendName(rawFriendName);

    const openaiSettings = resolveOpenaiSettings();
    const apiKey = openaiSettings.apiKey || '';

    const requiresOpenaiKey = openaiSettings.apiUrl.startsWith(
      'https://api.openai.com'
    );

    if (requiresOpenaiKey && !apiKey) {
      await msg
        .reply(serifs.aichat.nothing(exist.type))
        .catch((err) => log(`Missing key reply failed: ${String(err)}`));
      return { status: 'failed' };
    }

    const apiUrl = openaiSettings.apiUrl;

    const [playbookText, affinityContext, memoryContext] = await Promise.all([
      this.deps.buildPlaybookText?.() ?? Promise.resolve(''),
      this.deps.buildAffinityContext?.(msg.user, isMaster) ??
        Promise.resolve(''),
      this.deps.buildMemoryContext?.(msg.user, modelQuestion, {
        includePrivate: msg.isChat,
      }) ?? Promise.resolve(''),
    ]);

    const convCfg = config.aichat.conversation;
    const autoDowngradeTurns = convCfg?.autoDowngradeVisibilityAfterTurns ?? 3;
    const horizon = evaluateConversationHorizon({
      history: exist.history,
      ownerUserId: exist.ownerUserId,
      currentSpeakerUserId: msg.userId,
      currentText: question,
      isDirectMention: Boolean(exist.fromMention && !exist.isFallbackMention),
      isChat: msg.isChat,
      nowMs: this.now(),
      downgradePublicAfterTurns:
        autoDowngradeTurns > 0 ? autoDowngradeTurns : Number.POSITIVE_INFINITY,
    });

    const noticeParts: string[] = [];
    if (options.turnNotice) noticeParts.push(options.turnNotice);
    if (convCfg?.enableHorizonGuidance !== false && horizon.horizonNotice) {
      noticeParts.push(horizon.horizonNotice);
    }
    const effectiveTurnNotice =
      noticeParts.length > 0 ? noticeParts.join('\n') : undefined;

    const aiChat: AiChat = {
      question: modelQuestion,
      prompt,
      api: apiUrl,
      key: apiKey || '',
      history: exist.history,
      friendName: safeFriendName || undefined,
      fromMention: exist.fromMention,
      grounding: exist.grounding,
      timelineContext: exist.timelineContext,
      playbookText,
      affinityContext,
      memoryContext,
      allowWebTools: webToolsEnabled,
      allowSentinels: true,
      turnNotice: effectiveTurnNotice,
    };

    const genStartedAt = this.now();
    let result: ProviderDetailedResponse;
    try {
      result = await this.deps.genTextDetailed(aiChat, base64Files, msg, {
        abortSignal: options.abortSignal,
        onToolCallStart: options.onToolCallStart,
        onWriteToolStart: options.onCommitting,
      });
    } catch (err: unknown) {
      if (isAbortLikeError(err) || options.abortSignal?.aborted) {
        log('割り込みにより進行中の応答生成を中断しました');
        return { status: 'aborted' };
      }
      throw err;
    }
    const genElapsedMs = this.now() - genStartedAt;

    if (options.abortSignal?.aborted) {
      log('割り込みにより応答投稿を中断しました');
      return { status: 'aborted' };
    }

    if (result != null && 'error' in result) {
      log('The result is invalid due to an HTTP error.');
      await msg
        .reply(
          serifs.aichat.error(
            exist.type,
            typeof result.errorCode === 'number' ? result.errorCode : null,
            typeof result.errorMessage === 'string' ? result.errorMessage : null
          )
        )
        .catch((err) => log(`Error reply failed: ${String(err)}`));
      return { status: 'failed' };
    }

    if (result == null || result.text.trim() === '') {
      log(
        'The result is invalid. It seems that tokens and other items need to be reviewed.'
      );
      await msg
        .reply(serifs.aichat.error(exist.type))
        .catch((err) => log(`Empty reply notification failed: ${String(err)}`));
      return { status: 'failed' };
    }

    const cleanModelText = result.text.trim();

    if (cleanModelText === '[[IGNORE]]') {
      return { status: 'ignored', userText: question, isMaster };
    }
    if (cleanModelText === '[[REACT_ONLY]]') {
      return { status: 'react_only', userText: question, isMaster };
    }

    let displayText = cleanModelText;
    if (safeFriendName && containsMfmSyntax(safeFriendName)) {
      const escaped = safeFriendName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      displayText = displayText.replace(
        new RegExp(escaped, 'g'),
        plain(safeFriendName)
      );
    }

    const shouldAppendHashtag =
      exist.fromMention && !msg.isChat && !exist.isFallbackMention;
    let outgoingText = shouldAppendHashtag
      ? serifs.aichat.post(displayText)
      : displayText;

    const suffix = result.metadataSuffix.trim();
    if (suffix !== '') {
      outgoingText = `${outgoingText}\n${suffix}`;
    }

    options.onCommitting?.();

    const shouldVerifyParentNote =
      !msg.isChat &&
      (convCfg?.verifyParentNoteBeforeReply === true ||
        (convCfg?.verifyParentNoteBeforeReply !== false &&
          genElapsedMs >= 1000));
    if (shouldVerifyParentNote) {
      const parentExists = await verifyParentNoteExists(ai.api, msg.id, log);
      if (!parentExists) {
        return { status: 'parent_deleted' };
      }
    }

    const safeVisibility = computeSafeReplyVisibility(msg.visibility, {
      downgradePublicToHome:
        autoDowngradeTurns > 0 && horizon.shouldDowngradeVisibility,
    });
    const shouldOverrideVisibility =
      !msg.isChat &&
      safeVisibility != null &&
      safeVisibility !== msg.visibility;

    let replyNote: { id: string } | undefined;
    try {
      const attachments = result.attachments ?? [];
      const replyOpts: {
        files?: { id: string }[];
        visibility?: 'public' | 'home' | 'followers' | 'specified';
      } = {};
      if (attachments.length > 0) {
        replyOpts.files = attachments.map((artifact) => ({ id: artifact.id }));
      }
      if (shouldOverrideVisibility) {
        replyOpts.visibility = safeVisibility;
      }
      replyNote = (await msg.reply(
        outgoingText,
        Object.keys(replyOpts).length > 0 ? replyOpts : undefined
      )) as { id: string } | undefined;
    } catch (err: unknown) {
      log(
        `返信投稿に失敗しました（履歴は保持します）: ${err instanceof Error ? err.message : String(err)}`
      );
      return { status: 'failed' };
    }

    if (!msg.isChat && replyNote?.id != null) {
      bindPendingMisskeyActionConfirmationNote(
        msg.userId,
        msg.id,
        replyNote.id
      );
    }

    const replyId = replyNote?.id ?? randomUUID();
    const nowMs = this.now();
    const previousHistoryEntryCount =
      exist.historyEntryCount ?? exist.history?.length ?? 0;
    const historyItems = [...(exist.history ?? [])];
    historyItems.push({
      role: 'user',
      content: modelQuestion,
      speakerUserId: msg.userId,
      contextOnly: isEmptyMentionInvocation || undefined,
      systemNote: options.turnNotice,
      at: nowMs,
    });
    historyItems.push({ role: 'model', content: cleanModelText, at: nowMs });
    while (historyItems.length > DEFAULTS.MAX_HISTORY_LENGTH) {
      historyItems.shift();
    }

    const sessionId = exist.sessionId ?? randomUUID();
    const prevPostIds = exist.postIds ?? (exist.postId ? [exist.postId] : []);
    const nextPostIds = [...prevPostIds, replyId];
    while (nextPostIds.length > MAX_ACTIVE_POST_IDS) {
      const evictedId = nextPostIds.shift();
      if (evictedId && !msg.isChat) {
        this.deps.removeOldNoteContext?.(evictedId);
      }
    }

    const nextSnapshots: NonNullable<AiChatHist['historySnapshots']> = {};
    for (const postId of nextPostIds) {
      const snapshot = exist.historySnapshots?.[postId];
      if (snapshot) nextSnapshots[postId] = cloneHistoryItems(snapshot);
    }
    nextSnapshots[replyId] = cloneHistoryItems(historyItems);

    exist.sessionId = sessionId;
    exist.postId = replyId;
    exist.latestPostId = replyId;
    exist.postIds = nextPostIds;
    exist.updatedAt = nowMs;
    exist.expiresAt = nowMs + TIMEOUT_TIME;
    exist.api = aiChat.api;
    exist.history = historyItems;
    exist.historyEntryCount = previousHistoryEntryCount + 2;
    exist.historySnapshots = nextSnapshots;
    exist.youtubeUrls = youtubeUrls.length > 0 ? youtubeUrls : undefined;
    exist.isChat = msg.isChat;
    exist.chatUserId = msg.isChat ? msg.userId : undefined;
    exist.ownerUserId = exist.ownerUserId ?? msg.userId;
    exist.quotedFiles = undefined;

    if (history.findBySessionId(sessionId)) {
      history.update(exist);
    } else {
      history.insert(exist);
    }

    this.deps.subscribeReply(
      sessionId,
      msg.isChat,
      msg.isChat ? msg.userId : replyId,
      {
        sessionId,
        historyLength: historyItems.length,
      }
    );

    if (msg.isChat && historyItems.length <= 2) {
      this.deps.later(1000, () => {
        void Promise.resolve(
          ai.sendMessage(msg.userId, {
            text: '💡 チャット中に「aichat 終了」「aichat 終わり」「aichat やめる」「aichat 止めて」のいずれかと送信すると会話を終了できます。',
          })
        ).catch((err) => log(`Chat help send failed: ${String(err)}`));
      });
    }

    return { status: 'replied', userText: question, isMaster };
  }
}
