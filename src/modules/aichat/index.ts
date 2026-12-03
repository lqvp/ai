import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type * as Misskey from 'misskey-js';
import type { HandlerResult } from '@/ai.js';
import { ModuleCapabilityRegistry } from '@/capabilities/runtime.js';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import type Message from '@/message.js';
import type { Note } from '@/misskey/types.js';
import Module from '@/module.js';
import { fetchNoteFiles } from '@/services/media.js';
import type Stream from '@/stream.js';
import includes from '@/utils/includes.js';
import {
  AffinityStore,
  formatAffinityPromptContext,
  normalizeAcct,
} from './affinity-store.js';
import { postAutoNote } from './auto-note.js';
import { maybePostKeywordComposition } from './keyword-composition.js';
import { ChatHandler } from './chat-handler.js';
import {
  DEFAULTS,
  HOURS_TO_MS,
  MINUTES_TO_MS,
  TIMEOUT_TIME,
  TYPE_AICHAT,
} from './constants.js';
import { EmojiCatalog, type EmojiCatalogItem } from './emoji-catalog.js';
import { isBlockedAichatUser } from './engagement.js';
import {
  type AiChatHist,
  ChatHistoryRepository,
} from './history-repository.js';
import { auditInteraction } from './interaction-auditor.js';
import { McpClientManager } from './mcp-tools.js';
import { PlaybookLoader } from './playbook.js';
import { PromptTemplateLoader } from './prompt-templates.js';
import {
  createReactionFollowUpStateStore,
  ReactionFollowUpHandler,
} from './reaction-followup.js';
import { TextGenerator } from './text-generator.js';
import type { AiChat, Base64File, TimelineContext } from './types.js';
import {
  collectUrlInfo,
  formatTimelineContext,
  isYoutubeUrl,
} from './url-context.js';
import { WanderRunner } from './wander.js';
import { WanderStore } from './wander-store.js';

const RESTRICTED_VISIBILITIES = new Set(['specified', 'followers']);
const WANDER_TICK_MS = 5 * MINUTES_TO_MS;
const SESSION_SWEEP_INTERVAL_MS = 60_000;
const REPLY_CHAIN_CONTEXT_LIMIT = 8;
const USER_RECENT_CONTEXT_LIMIT = 5;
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
): { text: string }[] {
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
    .map((note) => contextNoteText(note))
    .filter((text): text is string => text != null)
    .slice(-limit)
    .map((text) => ({ text }));
}

export default class extends Module {
  public readonly name = 'aichat';
  private history!: ChatHistoryRepository;
  private generator!: TextGenerator;
  private capabilityRegistry!: ModuleCapabilityRegistry;
  private chatHandler!: ChatHandler;
  private playbookLoader!: PlaybookLoader;
  private promptTemplateLoader!: PromptTemplateLoader;
  private affinityStore!: AffinityStore;
  private emojiCatalog!: EmojiCatalog;
  private wanderStore!: WanderStore;
  private wanderRunner!: WanderRunner;
  private reactionFollowUp!: ReactionFollowUpHandler;
  private mcpClientManager?: McpClientManager;
  private mainStream?: ReturnType<Stream['useSharedConnection']>;
  /** keyword module 所有の学習済み単語コレクション(作文ノート用に参照) */
  private learnedKeywords?: import('lokijs').Collection<{
    keyword: string;
    learnedAt: number;
  }>;

  /** この生成ラウンドでLLMツールがリアクションを付けたノートIDと記録時刻 */
  private toolReactedNoteIds = new Map<string, number>();
  /** セッション単位の並行ターン直列化 */
  private sessionLocks = new Map<string, Promise<void>>();
  /** 同一ノートの重複到着ガード */
  private inFlightNoteIds = new Set<string>();

  @bindThis
  public install() {
    this.history = new ChatHistoryRepository(
      this.ai.getCollection('aichatHist', {
        indices: ['sessionId', 'postId', 'originalNoteId', 'chatUserId'],
      })
    );

    const isEnabled = config.aichat?.enabled ?? true;
    if (!isEnabled) {
      this.log('aichat機能が無効になっています');
      return false;
    }

    const openaiConfig = config.llm?.openai;
    const hasOpenaiCompatibleProvider = Boolean(
      openaiConfig?.apiKey?.trim() || openaiConfig?.baseUrl?.trim()
    );
    if (!hasOpenaiCompatibleProvider) {
      this.log('OpenAI互換APIが設定されていないためaichat機能を無効化します');
      return false;
    }

    const memoryDir = path.resolve(config.bot.memoryDir || '.');
    const playbookPath = config.aichat?.playbookPath
      ? path.resolve(config.aichat.playbookPath)
      : path.join(memoryDir, 'PLAYBOOK.md');

    const aiName = config.bot.names?.[0] || this.ai.account.name || '藍';
    const masterName = config.bot.master || 'admin';
    this.playbookLoader = new PlaybookLoader({
      filePath: playbookPath,
      aiName,
      master: masterName,
      log: (m) => this.log(m),
    });
    void this.playbookLoader.ensureSeeded();

    const promptDirectory = config.aichat.prompts?.directory
      ? path.resolve(config.aichat.prompts.directory)
      : path.join(memoryDir, 'prompts');
    this.promptTemplateLoader = new PromptTemplateLoader({
      directory: promptDirectory,
      aiName,
      master: masterName,
      log: (m) => this.log(m),
    });
    void this.promptTemplateLoader.ensureSeeded();

    this.affinityStore = new AffinityStore({
      filePath: path.join(memoryDir, 'aichat-affinity.json'),
      ignoreThreshold: config.aichat?.affinity?.ignoreThreshold ?? -30,
      decayIdleDays: config.aichat?.affinity?.decayIdleDays ?? 7,
      decayIntervalDays: config.aichat?.affinity?.decayIntervalDays ?? 3,
      log: (m) => this.log(m),
    });

    this.emojiCatalog = new EmojiCatalog({
      cacheFilePath: path.join(memoryDir, 'aichat-emojis-cache.json'),
      cacheTtlHours: config.aichat?.emojis?.cacheTtlHours ?? 6,
      nsfwCategories: config.aichat?.emojis?.nsfwCategories,
      fetchEmojis: async () => {
        const res = await this.ai.api<{ emojis?: EmojiCatalogItem[] }>(
          'emojis',
          {}
        );
        return res?.emojis ?? [];
      },
      log: (m) => this.log(m),
    });

    this.wanderStore = new WanderStore({
      filePath: path.join(memoryDir, 'aichat-wander.json'),
      log: (m) => this.log(m),
    });

    this.capabilityRegistry = new ModuleCapabilityRegistry(
      this.ai.modules,
      (m) => this.log(m)
    );

    const mcpServers = config.aichat.tools?.mcpServers;
    if (mcpServers && Object.keys(mcpServers).length > 0) {
      this.mcpClientManager = new McpClientManager(mcpServers, {
        log: (m) => this.log(m),
        clientName: 'misskey-ai',
        clientVersion: this.ai.version,
      });
      // 接続・tool discovery は起動中に終えておき、最初の会話ターンを待たせない。
      void this.mcpClientManager.createRuntime({ isMaster: true });
    }

    this.generator = new TextGenerator({
      log: (message) => this.log(message),
      isMasterUser: (msg) => this.isMasterUser(msg),
      isYoutubeUrl,
      collectUrlInfo: (aiChat) => collectUrlInfo(aiChat, (m) => this.log(m)),
      formatTimelineContext,
      getMisskeyTools: () => {
        const toolsConfig = config.aichat.tools?.misskey;
        if (toolsConfig?.enabled === false) return null;
        return {
          api: async (endpoint: string, param?: Record<string, unknown>) => {
            const result = await this.ai.api(endpoint, param);
            if (
              endpoint === 'notes/reactions/create' &&
              typeof param?.noteId === 'string'
            ) {
              this.toolReactedNoteIds.set(param.noteId, Date.now());
            }
            return result;
          },
          allowReaction: toolsConfig?.allowReaction !== false,
        };
      },
      getModuleCapabilityRuntime: (msg, runtimeOptions) => {
        if (config.aichat.orchestrator?.enabled !== true) return null;
        return this.capabilityRegistry.createRuntime(
          {
            ai: this.ai,
            msg,
            isMaster: this.isMasterUser(msg),
            log: (m) => this.log(m),
          },
          {
            maxActionsPerTurn:
              config.aichat.orchestrator.maxActionsPerTurn ?? 2,
            allowedRisks: runtimeOptions?.allowedRisks,
          }
        );
      },
      getMcpToolRuntimeProvider: () => this.mcpClientManager ?? null,
    });

    this.chatHandler = new ChatHandler({
      ai: this.ai,
      moduleName: this.name,
      history: this.history,
      log: (message) => this.log(message),
      genTextDetailed: (aiChat, files, msg) =>
        this.genTextDetailed(aiChat, files, msg),
      subscribeReply: (key, isChat, id, data) =>
        this.subscribeReply(key, isChat, id, data),
      removeOldNoteContext: (noteId) =>
        this.ai.repos.contexts.removeByNoteId(this.name, noteId),
      later: (ms, task) => this.later(ms, task),
      buildPlaybookText: () => this.playbookLoader.load(),
      buildAffinityContext: async (user, isMaster) => {
        if (config.aichat?.affinity?.enabled === false) return '';
        const friend = this.ai.lookupFriend(user.id);
        const entry = await this.affinityStore.getEntry(user, {
          isMaster,
          initialLoveSeed: friend?.love,
        });
        return formatAffinityPromptContext(entry, {
          isMaster,
          ignoreThreshold: config.aichat?.affinity?.ignoreThreshold ?? -30,
        });
      },
    });

    this.wanderRunner = new WanderRunner({
      api: (endpoint, param) => this.ai.api(endpoint, param),
      post: (param) => this.ai.post(param),
      react: (noteId, reaction, friend) =>
        this.ai.reactions.react(noteId, reaction, friend),
      lookupFriend: (userId) => this.ai.lookupFriend(userId),
      isFollowing: (userId) => this.isFollowing(userId),
      isMasterUser: (user) => this.ai.relationship.isMaster(user),
      isBlockedUser: (user) => isBlockedAichatUser(user),
      hasExistingConversationInChain: async (noteId) => {
        const inChildren = await this.findExistingHistoryInChain(
          noteId,
          'notes/children'
        );
        if (inChildren) return true;
        const inConv = await this.findExistingHistoryInChain(
          noteId,
          'notes/conversation'
        );
        return inConv != null;
      },
      affinityStore: this.affinityStore,
      emojiCatalog: this.emojiCatalog,
      playbookLoader: this.playbookLoader,
      promptTemplateLoader: this.promptTemplateLoader,
      wanderStore: this.wanderStore,
      history: this.history,
      subscribeReply: (key, isChat, noteId, data) =>
        this.subscribeReply(key, isChat, noteId, data),
      selfUserId: this.ai.account.id,
      postNotPublic: config.posting.forceNonPublic,
      config: {
        timelines: config.aichat?.wander?.timelines,
        followingOnly: config.aichat?.wander?.followingOnly,
        activeHoursStart: config.aichat?.wander?.activeHours?.start,
        activeHoursEnd: config.aichat?.wander?.activeHours?.end,
        minGapMinutes: config.aichat?.wander?.minGapMinutes,
        minRunsPerHour: config.aichat?.wander?.minRunsPerHour,
        maxRunsPerHour: config.aichat?.wander?.maxRunsPerHour,
        postCooldownMinutes: config.aichat?.wander?.postCooldownMinutes,
        maxReactionsPerRun: config.aichat?.wander?.maxReactionsPerRun,
        replyProbability: config.aichat?.wander?.replyProbability,
        postProbability: config.aichat?.wander?.postProbability,
        replyMaxAgeMinutes: config.aichat?.wander?.replyMaxAgeMinutes,
        reactionMaxAgeMinutes: config.aichat?.wander?.reactionMaxAgeMinutes,
        userReplyCooldownMinutes:
          config.aichat?.wander?.userReplyCooldownMinutes,
        userReactionCooldownMinutes:
          config.aichat?.wander?.userReactionCooldownMinutes,
        appendHashtag: config.aichat?.wander?.appendHashtag,
      },
      log: (m) => this.log(m),
    });

    this.reactionFollowUp = new ReactionFollowUpHandler({
      selfUserId: this.ai.account.id,
      history: this.history,
      affinityStore: this.affinityStore,
      playbookLoader: this.playbookLoader,
      promptTemplateLoader: this.promptTemplateLoader,
      isMasterUser: (user) => this.ai.relationship.isMaster(user),
      isBlockedUser: (user) => isBlockedAichatUser(user),
      post: (param) => this.ai.post(param),
      subscribeReply: (key, isChat, noteId, data) =>
        this.subscribeReply(key, isChat, noteId, data),
      postNotPublic: config.posting.forceNonPublic,
      affinityEnabled: config.aichat?.affinity?.enabled !== false,
      stateStore: createReactionFollowUpStateStore(
        path.join(memoryDir, 'aichat-reaction-followup.json'),
        { log: (m) => this.log(m) }
      ),
      config: config.aichat?.reactionFollowUp,
      log: (m) => this.log(m),
    });

    // セッションTTLと起動時孤立コンテキストの掃除
    this.sweepOrphanContexts();
    this.every(SESSION_SWEEP_INTERVAL_MS, this.sweepExpiredSessions, {
      immediate: true,
    });

    // ランダム時刻 TL 巡回 / レガシー autoNote の排他制御
    const wanderEnabled =
      config.aichat?.wander?.enabled ??
      Boolean(config.aichat.randomTalk?.enabled);

    if (wanderEnabled) {
      if (config.aichat.autoNote?.enabled) {
        this.log(
          '[aichat.wander] が有効なため、レガシーの [aichat.autoNote] は抑制されます'
        );
      }
      this.every(WANDER_TICK_MS, () => this.wanderRunner.runTick());
      this.log('ランダム時刻 TL 巡回(wander)を有効化: tick=5m');
    } else if (config.aichat.autoNote?.enabled) {
      const autoNoteConfig = config.aichat.autoNote;
      const interval =
        autoNoteConfig.intervalMinutes !== undefined &&
        !Number.isNaN(autoNoteConfig.intervalMinutes)
          ? autoNoteConfig.intervalMinutes * MINUTES_TO_MS
          : DEFAULTS.AUTO_NOTE_INTERVAL_HOURS * HOURS_TO_MS;
      this.every(
        interval +
          Math.random() *
            ((DEFAULTS.AUTO_NOTE_INTERVAL_HOURS * HOURS_TO_MS) / 20),
        this.autoNote
      );
      this.log(`レガシー自動ノート投稿を有効化: interval=${interval}ms`);
    }

    // keyword module が覚えた単語の作文ノート(1日1回・ランダム時刻JST)
    this.learnedKeywords = this.ai.getCollection<{
      keyword: string;
      learnedAt: number;
    }>('_keyword_learnedKeywords');
    this.every(MINUTES_TO_MS * 30, this.keywordComposition, {
      immediate: true,
    });

    // リアクション通知受信（好感度微増＋条件付き追いリプ）
    this.mainStream = this.ai.connection.useSharedConnection('main');
    this.mainStream.on('notification', this.onNotification);

    return {
      mentionHook: this.mentionHook,
      fallbackMentionHook: this.fallbackMentionHook,
      contextHook: this.contextHook,
      timeoutCallback: this.timeoutCallback,
    };
  }

  protected async onDispose(): Promise<void> {
    this.mainStream?.dispose();
    this.mainStream = undefined;
    this.reactionFollowUp?.dispose();
    const manager = this.mcpClientManager;
    this.mcpClientManager = undefined;
    if (manager) await manager.close();
  }

  @bindThis
  private onNotification(notification: Misskey.entities.Notification): void {
    if (notification.type !== 'reaction') return;
    void this.reactionFollowUp.handleNotification(notification).catch((err) => {
      this.log(
        `リアクション通知処理エラー: ${err instanceof Error ? err.message : String(err)}`
      );
    });
  }

  @bindThis
  private sweepOrphanContexts(): void {
    const contexts = this.ai.repos.contexts.findByModule(this.name);
    let cleaned = 0;
    for (const ctx of contexts) {
      const dataSessionId = (ctx.data as { sessionId?: string } | undefined)
        ?.sessionId;
      const sessionId = dataSessionId ?? ctx.key;
      const hasSession =
        (sessionId != null &&
          this.history.findBySessionId(sessionId) != null) ||
        (ctx.isChat &&
          ctx.userId != null &&
          this.history.findChat(ctx.userId) != null) ||
        (!ctx.isChat &&
          ctx.noteId != null &&
          this.history.findByPostId(ctx.noteId) != null);
      if (!hasSession) {
        this.ai.repos.contexts.remove(ctx);
        cleaned++;
      }
    }
    if (cleaned > 0) {
      this.log(`孤立したコンテキスト ${cleaned} 件を掃除しました`);
    }
  }

  @bindThis
  private sweepExpiredSessions(): void {
    const nowMs = Date.now();
    const expired = this.history.findExpired(nowMs);
    for (const doc of expired) {
      if (!doc.fromMention && doc.ownerAcct && doc.ownerResponded !== true) {
        const backoffMs =
          (config.aichat?.engagement?.noResponseBackoffMinutes ?? 720) *
          MINUTES_TO_MS;
        void this.wanderStore
          .recordNoResponse(doc.ownerAcct, nowMs + backoffMs, nowMs)
          .catch((err: unknown) => {
            this.log(
              `無反応バックオフ保存エラー: ${err instanceof Error ? err.message : String(err)}`
            );
          });
      }
      const key = doc.sessionId ?? doc.postId;
      this.unsubscribeReply(key);
      if (doc.postIds) {
        for (const id of doc.postIds) {
          this.ai.repos.contexts.removeByNoteId(this.name, id);
        }
      }
      this.history.remove(doc);
    }
  }

  @bindThis
  private async genTextDetailed(
    aiChat: AiChat,
    files: Base64File[],
    msg?: Message
  ) {
    const now = Date.now();
    for (const [id, ts] of this.toolReactedNoteIds) {
      if (now - ts > 3_600_000) this.toolReactedNoteIds.delete(id);
    }
    return this.generator.genTextDetailed(aiChat, files, msg);
  }

  @bindThis
  private isFollowing(userId: string): Promise<boolean> {
    return this.ai.relationship.isFollowing(userId);
  }

  @bindThis
  private isMasterUser(msg: Message): boolean {
    return this.ai.relationship.isMaster(msg.user);
  }

  private normalizedCommandText(msg: Message): string {
    if (msg.text == null) return '';
    return (msg.extractedText ?? msg.text)
      .trim()
      .replace(/\s+/g, '')
      .toLowerCase();
  }

  private isChatEndCommand(msg: Message): boolean {
    if (!msg.isChat) return false;
    return CHAT_END_COMMANDS.has(this.normalizedCommandText(msg));
  }

  /** LLMを介さないユーザー自身の応答可否コマンド。 */
  private async handleEngagementCommand(
    msg: Message
  ): Promise<HandlerResult | null> {
    const normalized = this.normalizedCommandText(msg);
    const optOut = OPT_OUT_COMMANDS.has(normalized);
    const optIn = OPT_IN_COMMANDS.has(normalized);
    if (!optOut && !optIn) return null;

    try {
      const friend = this.ai.lookupFriend(msg.userId);
      await this.affinityStore.setOptedOut(msg.user, optOut, {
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
      this.log(
        `応答可否設定の保存に失敗しました: ${err instanceof Error ? err.message : String(err)}`
      );
      await msg
        .reply('応答設定の保存に失敗しました。時間をおいて再度お試しください。')
        .catch(() => {});
    }
    return { reaction: null, immediate: true };
  }

  private async runWithSessionLock<T>(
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

  private async checkPreLlmIgnore(msg: Message): Promise<boolean> {
    const isMaster = this.isMasterUser(msg);
    if (isBlockedAichatUser(msg.user)) return true;
    const friend = this.ai.lookupFriend(msg.userId);
    const entry = await this.affinityStore.getEntry(msg.user, {
      isMaster,
      initialLoveSeed: friend?.love,
    });
    if (entry.optedOut) return true;
    if (isMaster) return false;
    if (config.aichat?.affinity?.enabled === false) return false;
    return this.affinityStore.getTier(entry.score, false) === 'ignore';
  }

  private async auditAndUpdateAffinity(
    msg: Message,
    userText: string,
    isMaster: boolean,
    turnSeq: number,
    options: { allowReaction: boolean }
  ): Promise<string | null> {
    const friend = this.ai.lookupFriend(msg.userId);
    const entry = await this.affinityStore.getEntry(msg.user, {
      isMaster,
      initialLoveSeed: friend?.love,
    });

    const isRemote = msg.user.host != null;
    const palette = options.allowReaction
      ? await this.emojiCatalog.selectPalette(userText, {
          isRemoteNote: isRemote,
          maxCount: 25,
        })
      : [];

    const auditSystemPrompt =
      await this.promptTemplateLoader.load('interaction-audit');
    const audit = await auditInteraction({
      systemPrompt: auditSystemPrompt,
      userText,
      currentNote: entry.notes,
      currentScore: entry.score,
      isMaster,
      emojiPalette: palette,
      allowNoteUpdate: config.aichat?.affinity?.enabled !== false,
      allowReaction: options.allowReaction,
      log: (m) => this.log(m),
    });

    if (config.aichat?.affinity?.enabled !== false) {
      try {
        await this.affinityStore.applyInteractionUpdate({
          user: msg.user,
          isMaster,
          delta: audit.delta,
          note: audit.note,
          userText,
          source: 'chat',
          turnSeq,
          initialLoveSeed: friend?.love,
        });
      } catch (err: unknown) {
        // 破損ファイルの保全を優先しつつ、保存失敗だけで
        // リアクション選択まで止めない。
        this.log(
          `好感度更新をスキップしました: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (!options.allowReaction) return null;
    return this.emojiCatalog.validateReaction(audit.reaction, {
      isRemoteNote: isRemote,
      fallback: 'like',
    });
  }

  private async runStep2Audit(
    msg: Message,
    userText: string,
    isMaster: boolean,
    turnSeq: number,
    options: { react: boolean }
  ): Promise<string | null> {
    if (config.aichat?.audit?.enabled === false) return null;
    try {
      const allowReaction =
        options.react && !msg.isChat && !this.toolReactedNoteIds.has(msg.id);

      const validated = await this.auditAndUpdateAffinity(
        msg,
        userText,
        isMaster,
        turnSeq,
        { allowReaction }
      );
      if (!allowReaction || !validated) return null;

      const reacted = await this.ai.reactions.react(
        msg.id,
        validated,
        msg.friend
      );
      if (!reacted && validated.startsWith(':')) {
        await this.ai.reactions.react(msg.id, 'like', msg.friend);
        return 'like';
      }
      return validated;
    } catch (err: unknown) {
      this.log(
        `Step2監査処理エラー: ${err instanceof Error ? err.message : String(err)}`
      );
      return null;
    }
  }

  private async fetchInitialTimelineContext(
    msg: Message
  ): Promise<TimelineContext | undefined> {
    if (msg.isChat) return undefined;

    const [replyTargetResult, conversationResult, userNotesResult] =
      await Promise.allSettled([
        msg.replyId
          ? this.ai.api<Note | undefined>('notes/show', {
              noteId: msg.replyId,
            })
          : Promise.resolve(undefined),
        msg.replyId
          ? this.ai.api<Note[] | undefined>('notes/conversation', {
              noteId: msg.replyId,
              limit: REPLY_CHAIN_CONTEXT_LIMIT,
            })
          : Promise.resolve(undefined),
        this.ai.api<Note[] | undefined>('users/notes', {
          userId: msg.userId,
          limit: USER_RECENT_CONTEXT_LIMIT + 1,
          withReplies: true,
        }),
      ]);

    if (replyTargetResult.status === 'rejected') {
      this.log(
        `返信先ノートの取得に失敗しました: ${String(replyTargetResult.reason)}`
      );
    }
    if (conversationResult.status === 'rejected') {
      this.log(
        `返信チェーン文脈の取得に失敗しました: ${String(conversationResult.reason)}`
      );
    }
    if (userNotesResult.status === 'rejected') {
      this.log(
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

  private async executeChatTurn(
    targetHist: AiChatHist,
    msg: Message
  ): Promise<HandlerResult> {
    // ユーザー発言自体が活動なので、LLM応答を待たずに期限を延長する。
    // 長い生成中にスイーパーが進行中セッションを削除するのを防ぐ。
    targetHist.expiresAt = Date.now() + TIMEOUT_TIME;

    const turnSeq = this.affinityStore.issueTurnSeq(msg.user);
    const result = await this.chatHandler.handle(targetHist, msg);

    if (result.status === 'failed') {
      return { reaction: null, immediate: true };
    }

    if (result.status === 'ignored') {
      void this.runStep2Audit(msg, result.userText, result.isMaster, turnSeq, {
        react: false,
      });
      return { reaction: null, immediate: true };
    }

    if (result.status === 'react_only') {
      if (msg.isChat) {
        void this.runStep2Audit(
          msg,
          result.userText,
          result.isMaster,
          turnSeq,
          {
            react: false,
          }
        );
        return { reaction: null, immediate: true };
      }

      // react_only の場合のみ Step 2 を使ってリアクション1つを選び、ai.ts へ委譲する
      if (config.aichat?.audit?.enabled === false) {
        return { reaction: 'like' };
      }
      try {
        const validated = await this.auditAndUpdateAffinity(
          msg,
          result.userText,
          result.isMaster,
          turnSeq,
          { allowReaction: !this.toolReactedNoteIds.has(msg.id) }
        );
        return { reaction: validated ?? 'like' };
      } catch (err: unknown) {
        this.log(
          `Step2(react_only)監査エラー: ${err instanceof Error ? err.message : String(err)}`
        );
        return { reaction: 'like' };
      }
    }

    // 通常返信: ai.ts 側のデフォルト 'love' を抑止し、Step 2 が非同期でリアクションする
    void this.runStep2Audit(msg, result.userText, result.isMaster, turnSeq, {
      react: !msg.isChat,
    });
    return { reaction: null, immediate: true };
  }

  private async startNewConversation(
    msg: Message,
    options: { isFallbackMention: boolean }
  ): Promise<boolean | HandlerResult> {
    if (this.inFlightNoteIds.has(msg.id)) {
      return { reaction: null, immediate: true };
    }
    this.inFlightNoteIds.add(msg.id);

    try {
      const engagementResult = await this.handleEngagementCommand(msg);
      if (engagementResult) return engagementResult;

      if (await this.checkPreLlmIgnore(msg)) {
        this.log(`応答停止/好感度しきい値のため応答をスキップ: ${msg.userId}`);
        return { reaction: null, immediate: true };
      }

      const requireFollowing = config.aichat?.followingOnly !== false;
      if (
        requireFollowing &&
        !this.isMasterUser(msg) &&
        !(await this.isFollowing(msg.userId))
      ) {
        this.log('The user is not following me: ' + msg.userId);
        if (!options.isFallbackMention) {
          await msg
            .reply('あなたはaichatを実行する権限がありません。')
            .catch(() => {});
        }
        return { reaction: null, immediate: true };
      }

      const sessionKey = msg.isChat ? `chat:${msg.userId}` : `note:${msg.id}`;
      return await this.runWithSessionLock(sessionKey, async () => {
        if (msg.isChat) {
          const exist = this.history.findChat(msg.userId);
          if (exist != null) {
            return await this.executeChatTurn(exist, msg);
          }
        } else {
          const exist = await this.findExistingHistoryInChain(
            msg.id,
            'notes/conversation'
          );
          if (exist != null) return false;
        }

        const nowMs = Date.now();
        const current: AiChatHist = {
          sessionId: msg.isChat ? `chat:${msg.userId}` : randomUUID(),
          postId: msg.id,
          createdAt: nowMs,
          updatedAt: nowMs,
          expiresAt: nowMs + TIMEOUT_TIME,
          type: TYPE_AICHAT,
          fromMention: true,
          isFallbackMention: options.isFallbackMention,
          isChat: msg.isChat,
          chatUserId: msg.isChat ? msg.userId : undefined,
          ownerUserId: msg.userId,
        };

        if (msg.quoteId) {
          try {
            const quotedNote = await this.ai.api<
              Partial<{ text: string; visibility: string }>
            >('notes/show', {
              noteId: msg.quoteId,
            });
            if (
              quotedNote.visibility &&
              RESTRICTED_VISIBILITIES.has(quotedNote.visibility)
            ) {
              this.log(
                `限定公開の引用元ノート(${msg.quoteId})は情報漏えい防止のためスキップします`
              );
            } else {
              if (quotedNote.text) {
                current.history = [
                  {
                    role: 'user',
                    content:
                      'ユーザーが与えた前情報である、引用された文章: ' +
                      quotedNote.text,
                  },
                ];
              }
              current.quotedFiles = await fetchNoteFiles(
                this.ai.api,
                msg.quoteId,
                {
                  includeUrl: true,
                  log: (m) => this.log(m),
                }
              );
            }
          } catch (err: unknown) {
            this.log(
              `引用元ノートの取得に失敗しました: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        }

        current.timelineContext = await this.fetchInitialTimelineContext(msg);

        return await this.executeChatTurn(current, msg);
      });
    } finally {
      this.inFlightNoteIds.delete(msg.id);
    }
  }

  @bindThis
  private async mentionHook(msg: Message) {
    // モジュール名（aichat）に加えて aiName（例: ツナ）でも起動できるようにする。
    // 判定は先頭のアカウントメンションを除いた本文に対して行う。
    // ノート全体を見ると、botのユーザー名がaiNameと一致する場合に
    // `@bot remind 〜` 等の他モジュールのコマンドまで横取りしてしまう。
    const keywords = [this.name, ...(config.bot.names ?? [])];
    if (!includes(msg.extractedText, keywords)) {
      return false;
    }
    this.log('AiChat requested');
    return this.startNewConversation(msg, { isFallbackMention: false });
  }

  @bindThis
  private async fallbackMentionHook(msg: Message) {
    const orchestratorEnabled = config.aichat.orchestrator?.enabled === true;
    if (config.aichat?.respondToAllMentions !== true && !orchestratorEnabled) {
      return false;
    }
    this.log(
      orchestratorEnabled
        ? 'AiChat fallback/orchestrator mention requested'
        : 'AiChat fallback mention requested'
    );
    return this.startNewConversation(msg, { isFallbackMention: true });
  }

  @bindThis
  private async contextHook(key: string | null, msg: Message, data?: unknown) {
    this.log('contextHook...');
    if (!msg.isChat && msg.replyId) {
      // 追いリプ待機中の本文返信を即時記録し、遅延送信との競合を止める
      this.reactionFollowUp.markUserReply(msg.replyId, msg.userId);
    }
    if (this.inFlightNoteIds.has(msg.id)) {
      return { reaction: null, immediate: true };
    }
    this.inFlightNoteIds.add(msg.id);

    try {
      const ctxData = (data ?? {}) as {
        sessionId?: string;
      };
      const sessionId = ctxData.sessionId ?? key ?? undefined;
      const lockKey = sessionId ?? (msg.isChat ? `chat:${msg.userId}` : msg.id);

      return await this.runWithSessionLock(lockKey, async () => {
        const engagementResult = await this.handleEngagementCommand(msg);
        if (engagementResult) return engagementResult;

        // チャットモードで終了コマンドが送られた場合。
        // 進行中ターンと同じセッションロックを取ってから履歴を削除する。
        if (this.isChatEndCommand(msg)) {
          const endingSession =
            (sessionId ? this.history.findBySessionId(sessionId) : null) ??
            this.history.findChat(msg.userId);
          if (endingSession != null) {
            this.history.remove(endingSession);
            if (key != null) this.unsubscribeReply(key);
            if (endingSession.sessionId && endingSession.sessionId !== key) {
              this.unsubscribeReply(endingSession.sessionId);
            }
            await msg
              .reply(
                '藍チャットを終了しました。また何かあればお声がけくださいね！'
              )
              .catch(() => {});
            return { reaction: 'like' };
          }
        }

        let exist: AiChatHist | null = sessionId
          ? this.history.findBySessionId(sessionId)
          : null;

        if (!exist) {
          exist = msg.isChat
            ? this.history.findChat(msg.userId)
            : msg.replyId
              ? this.history.findByPostId(msg.replyId)
              : null;
        }

        if (exist == null) {
          this.log('conversation context is not found; cleaning up.');
          if (key != null) this.unsubscribeReply(key);
          return false;
        }

        const nowMs = Date.now();
        const expiresAt = exist.expiresAt ?? exist.createdAt + TIMEOUT_TIME;
        if (nowMs >= expiresAt) {
          this.log('conversation context expired; cleaning up.');
          if (key != null) this.unsubscribeReply(key);
          if (exist.sessionId && exist.sessionId !== key) {
            this.unsubscribeReply(exist.sessionId);
          }
          this.history.remove(exist);
          return false;
        }

        if (await this.checkPreLlmIgnore(msg)) {
          const ownsSession =
            exist.ownerUserId === msg.userId ||
            (msg.isChat && exist.chatUserId === msg.userId);
          if (ownsSession) {
            if (key != null) this.unsubscribeReply(key);
            if (exist.sessionId && exist.sessionId !== key) {
              this.unsubscribeReply(exist.sessionId);
            }
            this.history.remove(exist);
          } else {
            this.log(
              `好感度しきい値以下の第三者入力を無視します: ${msg.userId}`
            );
          }
          return { reaction: null, immediate: true };
        }

        const isBotInitiatedOwner =
          !exist.fromMention && exist.ownerUserId === msg.userId;
        const requireFollowing = config.aichat?.followingOnly !== false;
        if (
          requireFollowing &&
          !this.isMasterUser(msg) &&
          !isBotInitiatedOwner &&
          !(await this.isFollowing(msg.userId))
        ) {
          this.log('The user is not following me: ' + msg.userId);
          await msg
            .reply('あなたはaichatを実行する権限がありません。')
            .catch(() => {});
          return { reaction: null, immediate: true };
        }

        // ノート上で別ユーザーからの返信、または古いターンへの返信が来た場合は新セッションへ分岐する。
        // 履歴長ではなく返信先ノートIDに紐付けたスナップショットを使い、履歴上限到達後の取り違えを防ぐ。
        const replyTargetId = !msg.isChat ? (msg.replyId ?? null) : null;
        const latestPostId = exist.latestPostId ?? exist.postId;
        const isDifferentUser =
          exist.ownerUserId != null && exist.ownerUserId !== msg.userId;
        const isOldTurnReply = Boolean(
          replyTargetId && replyTargetId !== latestPostId
        );
        const isBranch = Boolean(
          replyTargetId && (isDifferentUser || isOldTurnReply)
        );

        if (!exist.fromMention && exist.ownerUserId === msg.userId) {
          // 古いターンへ返信して分岐する場合も、元セッションの無反応判定を残さない。
          exist.ownerResponded = true;
        }

        let targetSession = exist;
        if (isBranch && replyTargetId) {
          const snapshot = exist.historySnapshots?.[replyTargetId];
          const baseHistory =
            snapshot ??
            (replyTargetId === latestPostId ? exist.history : undefined);
          if (!baseHistory) {
            this.log(
              `返信先ターン(${replyTargetId})の履歴スナップショットが保持範囲外のため分岐しません`
            );
            this.ai.repos.contexts.removeByNoteId(this.name, replyTargetId);
            return { reaction: null, immediate: true };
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
        if (isBranch) {
          targetSession.timelineContext =
            await this.fetchInitialTimelineContext(msg);
        }
        return await this.executeChatTurn(targetSession, msg);
      });
    } finally {
      this.inFlightNoteIds.delete(msg.id);
    }
  }

  private async findExistingHistoryInChain(
    noteId: string,
    endpoint: 'notes/conversation' | 'notes/children'
  ): Promise<AiChatHist | null> {
    const data = await this.ai.api<Note[] | undefined>(endpoint, { noteId });
    if (data == undefined) return null;
    return this.history.findAnyByPostIds(data.map((message) => message.id));
  }

  @bindThis
  private async autoNote() {
    await postAutoNote({
      log: (message) => this.log(message),
      genText: async (aiChat, files) => {
        const res = await this.genTextDetailed(aiChat, files);
        if (res == null || 'error' in res) return res;
        return `${res.text}${res.metadataSuffix}`;
      },
      post: (options) => this.ai.post(options),
    });
  }

  @bindThis
  private async keywordComposition() {
    await maybePostKeywordComposition({
      log: (message) => this.log(message),
      genText: async (aiChat, files) => {
        const res = await this.genTextDetailed(aiChat, files);
        if (res == null || 'error' in res) return res;
        return `${res.text}${res.metadataSuffix}`;
      },
      post: (options) => this.ai.post(options),
      buildPrompt: (keywords) =>
        this.promptTemplateLoader.load('keyword-composition', {
          keywords: keywords.map((keyword) => `「${keyword}」`).join('、'),
        }),
      buildPlaybookText: () => this.playbookLoader.load(),
      getKeywordsSince: (sinceMs) => {
        if (!this.learnedKeywords) return [];
        return this.learnedKeywords
          .find({ learnedAt: { $gte: sinceMs } })
          .map((item) => item.keyword);
      },
      getLastCompositionDate: () =>
        (this.getData() as { lastKeywordCompositionDate?: string })
          .lastKeywordCompositionDate,
      setLastCompositionDate: (dateKey) => {
        this.setData({
          ...this.getData(),
          lastKeywordCompositionDate: dateKey,
        });
      },
      getLastCompositionAt: () =>
        (this.getData() as { lastKeywordCompositionAt?: number })
          .lastKeywordCompositionAt,
      setLastCompositionAt: (ms) => {
        this.setData({
          ...this.getData(),
          lastKeywordCompositionAt: ms,
        });
      },
      getScheduledCompositionAt: () =>
        (this.getData() as { scheduledKeywordCompositionAt?: number })
          .scheduledKeywordCompositionAt,
      setScheduledCompositionAt: (ms) => {
        this.setData({
          ...this.getData(),
          scheduledKeywordCompositionAt: ms,
        });
      },
    });
  }

  /**
   * アップグレード前に永続化されていた旧 timers レコードを安全にドレインする。
   * 進行中セッションの有効期限内であれば削除せず無視する。
   */
  @bindThis
  private async timeoutCallback(data: unknown) {
    const { isChat, userId, id } = (data ?? {}) as {
      isChat?: boolean;
      userId?: string;
      id?: string;
    };
    const exist =
      isChat && userId
        ? this.history.findChat(userId)
        : id
          ? this.history.findByPostId(id)
          : null;

    if (!exist) return;
    const expiresAt = exist.expiresAt ?? exist.createdAt + TIMEOUT_TIME;
    if (Date.now() < expiresAt) return;

    this.unsubscribeReply(exist.sessionId ?? exist.postId);
    this.history.remove(exist);
  }
}
