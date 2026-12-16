import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type * as Misskey from 'misskey-js';
import type { HandlerResult } from '@/ai.js';
import { ModuleCapabilityRegistry } from '@/capabilities/runtime.js';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import type Message from '@/message.js';
import Module from '@/module.js';
import type Stream from '@/stream.js';
import includes from '@/utils/includes.js';
import { hasLeadingMentionOf } from '@/utils/mentions.js';
import {
  AffinityStore,
  formatAffinityPromptContext,
  normalizeAcct,
} from './affinity-store.js';
import { postAutoNote } from './auto-note.js';
import {
  AutonomousEventBus,
  createEventFollowUpStore,
} from './autonomous-bus.js';
import { ChatHandler } from './chat-handler.js';
import {
  DEFAULTS,
  FALLBACK_REACTION,
  HOURS_TO_MS,
  MINUTES_TO_MS,
  TIMEOUT_TIME,
  TYPE_AICHAT,
} from './constants.js';
import { EmojiCatalog, type EmojiCatalogItem } from './emoji-catalog.js';
import {
  handleEngagementCommand,
  isBlockedAichatUser,
  commandTextWithoutLeadingMentions,
  isChatEndCommand,
  shouldIgnoreBeforeLlm,
} from './engagement.js';
import { AutonomySafetyController } from './guardrails/provenance-gate.js';
import {
  type AiChatHist,
  ChatHistoryRepository,
} from './history-repository.js';
import { maybePostKeywordComposition } from './keyword-composition.js';
import { handleMemoryCommand } from './memory/memory-commands.js';
import { buildMemoryPromptContext } from './memory/memory-context.js';
import { AichatMemoryExtractor } from './memory/memory-extractor.js';
import {
  migrateAffinityNotes,
  migrateLegacyAichatMemory,
} from './memory/memory-migration.js';
import { AichatMemoryStore } from './memory/memory-store.js';
import { createBotActionObservation } from './memory/observation.js';
import { McpClientManager } from './mcp-tools.js';
import {
  buildReplyChainContext,
  fetchInitialTimelineContext,
  fetchQuotedNoteContext,
  findExistingHistoryInChain,
} from './note-context.js';
import { PlaybookLoader } from './playbook.js';
import { PresenceSignaler } from './presence-signaler.js';
import { PromptTemplateLoader } from './prompt-templates.js';
import type { GenTextRuntimeOptions } from './providers/types.js';
import {
  createReactionFollowUpStateStore,
  ReactionFollowUpHandler,
} from './reaction-followup.js';
import { SessionLifecycleManager } from './session-lifecycle.js';
import { Step2AuditCoordinator } from './step2-audit.js';
import { TextGenerator } from './text-generator.js';
import { SessionTurnController } from './turn-controller.js';
import type { AiChat, Base64File } from './types.js';
import {
  collectUrlInfo,
  formatTimelineContext,
  isYoutubeUrl,
} from './url-context.js';
import { WanderRunner } from './wander.js';
import { WanderStore } from './wander-store.js';
import {
  consumePendingMisskeyActionConfirmation,
  MISSKEY_ACTION_CONFIRM_TEXT,
} from '../misskey-actions/pending-confirmations.js';

export { buildReplyChainContext };

const WANDER_TICK_MS = 5 * MINUTES_TO_MS;
const SESSION_SWEEP_INTERVAL_MS = 60_000;

const INTERRUPTED_REPLY_NOTICE =
  'この発言は前の返答を生成している途中に送信された割り込み/追記リプライです。前の発言とは別の入力として扱い、直前のやり取りも踏まえて今回の発言に応答してください。';
const THREAD_REPLY_NOTICE =
  'この発言はあなたの最新返信ではなく、会話途中のユーザーノートまたは古いターンへの返信です。連続した複数リプライの一部の可能性があるため、重複として無視せず今回の発言に応答してください。';

export default class extends Module {
  public readonly name = 'aichat';
  private history!: ChatHistoryRepository;
  private generator!: TextGenerator;
  private capabilityRegistry!: ModuleCapabilityRegistry;
  private chatHandler!: ChatHandler;
  private playbookLoader!: PlaybookLoader;
  private promptTemplateLoader!: PromptTemplateLoader;
  private affinityStore!: AffinityStore;
  private memoryStore?: AichatMemoryStore;
  private memoryExtractor?: AichatMemoryExtractor;
  private readonly memoryExtractionInFlight = new Set<string>();
  private emojiCatalog!: EmojiCatalog;
  private wanderStore!: WanderStore;
  private wanderRunner!: WanderRunner;
  private reactionFollowUp!: ReactionFollowUpHandler;
  private step2Audit!: Step2AuditCoordinator;
  private sessionLifecycle!: SessionLifecycleManager;
  private safetyController!: AutonomySafetyController;
  private turnController!: SessionTurnController;
  private presenceSignaler!: PresenceSignaler;
  private eventBus?: AutonomousEventBus;
  private mcpClientManager?: McpClientManager;
  private mainStream?: ReturnType<Stream['useSharedConnection']>;
  /** keyword module 所有の学習済み単語コレクション(作文ノート用に参照) */
  private learnedKeywords?: import('lokijs').Collection<{
    keyword: string;
    learnedAt: number;
  }>;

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

    if (config.aichat?.memory?.enabled !== false) {
      const memoryPath = config.aichat?.memory?.path
        ? path.resolve(config.aichat.memory.path)
        : path.join(memoryDir, 'aichat-memory.json');
      this.memoryStore = new AichatMemoryStore({
        filePath: memoryPath,
        log: (m) => this.log(m),
      });
      this.memoryExtractor = new AichatMemoryExtractor({
        store: this.memoryStore,
        log: (m) => this.log(m),
        defaultTtlDays: {
          observation: config.aichat?.memory?.observationRetentionDays ?? 14,
          event: config.aichat?.memory?.eventRetentionDays ?? 30,
          episode: config.aichat?.memory?.episodeRetentionDays ?? 180,
        },
      });
      void this.runLegacyMemoryImport(memoryDir).catch((err: unknown) => {
        this.log(
          `legacy memory migration failed: ${err instanceof Error ? err.message : String(err)}`
        );
      });
    }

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

    this.safetyController = new AutonomySafetyController({
      getConfig: () => config.aichat?.guardrails,
      log: (m) => this.log(m),
    });
    this.turnController = new SessionTurnController();
    this.presenceSignaler = new PresenceSignaler({
      api: (endpoint, param) => this.ai.api(endpoint, param),
      isEnabled: () =>
        this.safetyController.isFeatureEnabled('presenceReaction'),
      getConfig: () => config.aichat?.presenceReaction,
      log: (m) => this.log(m),
    });
    if (this.memoryStore) {
      this.eventBus = new AutonomousEventBus({
        memoryStore: this.memoryStore,
        stateStore: createEventFollowUpStore(
          path.join(memoryDir, 'aichat-event-followup.json'),
          { log: (m) => this.log(m) }
        ),
        safety: this.safetyController,
        getConfig: () => config.aichat?.eventFollowUp,
        log: (m) => this.log(m),
      });
    }

    this.step2Audit = new Step2AuditCoordinator({
      affinityStore: this.affinityStore,
      emojiCatalog: this.emojiCatalog,
      promptTemplateLoader: this.promptTemplateLoader,
      lookupFriend: (userId) => this.ai.lookupFriend(userId),
      react: (noteId, reaction, friend) =>
        this.ai.reactions.react(noteId, reaction, friend),
      replaceReaction: (noteId, nextEmoji, createReaction) =>
        this.presenceSignaler.replaceWithFinalReaction(
          noteId,
          nextEmoji,
          createReaction
        ),
      log: (m) => this.log(m),
    });

    this.sessionLifecycle = new SessionLifecycleManager({
      moduleName: this.name,
      history: this.history,
      contexts: this.ai.repos.contexts,
      wanderStore: this.wanderStore,
      unsubscribeReply: (key) => this.unsubscribeReply(key),
      onSessionExpired: (session) => {
        void this.extractSessionMemory(session, 'expired').catch(
          (err: unknown) => {
            this.log(
              `memory extraction on expiry failed: ${err instanceof Error ? err.message : String(err)}`
            );
          }
        );
      },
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
      botUserId: this.ai.account.id,
      isVerifiedMasterUserId: (msg) =>
        this.ai.relationship.isVerifiedMasterUserId(msg.user),
      isYoutubeUrl,
      collectUrlInfo: (aiChat) => collectUrlInfo(aiChat, (m) => this.log(m)),
      formatTimelineContext,
      getMisskeyTools: () => {
        const toolsConfig = config.aichat.tools?.misskey;
        if (toolsConfig?.enabled === false) return null;
        return {
          api: async (endpoint: string, param?: Record<string, unknown>) => {
            if (
              endpoint === 'notes/reactions/create' &&
              typeof param?.noteId === 'string'
            ) {
              // 思考中リアクションとMisskeyの1ユーザー1リアクション制約が衝突しないよう先に解除する
              await this.presenceSignaler.clearPresenceReaction(param.noteId);
            }
            const result = await this.ai.api(endpoint, param);
            if (
              endpoint === 'notes/reactions/create' &&
              typeof param?.noteId === 'string'
            ) {
              this.step2Audit.markToolReacted(param.noteId);
            }
            return result;
          },
          allowReaction: toolsConfig?.allowReaction !== false,
        };
      },
      getMemoryTools: () => {
        if (!this.memoryStore) return null;
        if (config.aichat?.memory?.readEnabled === false) return null;
        return {
          store: this.memoryStore,
          resolveUser: (reference) => this.resolveMemoryToolUser(reference),
          isUserOptedOut: async (userId) => {
            if (!this.memoryStore) return false;
            return (
              (await this.memoryStore.isMemoryOptedOut(userId)) ||
              (await this.affinityStore.isUserOptedOut(userId))
            );
          },
        };
      },
      getModuleCapabilityRuntime: (msg, runtimeOptions) => {
        if (config.aichat.orchestrator?.enabled !== true) return null;
        return this.capabilityRegistry.createRuntime(
          {
            ai: this.ai,
            msg,
            isMaster: this.isMasterUser(msg),
            isVerifiedMasterUserId: this.ai.relationship.isVerifiedMasterUserId(
              msg.user
            ),
            log: (m) => this.log(m),
          },
          {
            maxActionsPerTurn:
              config.aichat.orchestrator.maxActionsPerTurn ?? 2,
            allowedRisks: runtimeOptions?.allowedRisks,
            hasThirdPartyContext: runtimeOptions?.hasThirdPartyContext,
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
      genTextDetailed: (aiChat, files, msg, runtimeOptions) =>
        this.genTextDetailed(aiChat, files, msg, runtimeOptions),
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
        const memoryOptedOut = this.memoryStore
          ? await this.memoryStore.isMemoryOptedOut(user.id)
          : false;
        return formatAffinityPromptContext(
          memoryOptedOut ? { ...entry, notes: '' } : entry,
          {
            isMaster,
            ignoreThreshold: config.aichat?.affinity?.ignoreThreshold ?? -30,
          }
        );
      },
      buildMemoryContext: async (user, queryText, options) => {
        if (!this.memoryStore) return '';
        if (config.aichat?.memory?.readEnabled === false) return '';
        const friend = this.ai.lookupFriend(user.id);
        const affinityEntry = await this.affinityStore.getEntry(user, {
          isMaster: this.ai.relationship.isMaster(user),
          initialLoveSeed: friend?.love,
        });
        if (affinityEntry.optedOut) return '';
        if (await this.memoryStore.isMemoryOptedOut(user.id)) return '';
        return buildMemoryPromptContext(this.memoryStore, {
          userId: user.id,
          queryText,
          maxUserEntries: config.aichat?.memory?.maxInjectedUserEntries ?? 4,
          maxObservations: config.aichat?.memory?.maxInjectedObservations ?? 2,
          includePrivate: options.includePrivate,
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
        const inChildren = await findExistingHistoryInChain(
          this.ai.api,
          this.history,
          noteId,
          'notes/children'
        );
        if (inChildren) return true;
        const inConv = await findExistingHistoryInChain(
          this.ai.api,
          this.history,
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
      recordObservation: (params) => {
        if (
          !this.memoryStore ||
          config.aichat?.memory?.writeEnabled === false
        ) {
          return;
        }
        const entry = createBotActionObservation({
          ...params,
          retentionDays: config.aichat?.memory?.observationRetentionDays ?? 14,
        });
        if (!entry) return;
        void this.memoryStore.upsertEntries([entry]).catch((err: unknown) => {
          this.log(
            `bot observation memory save failed: ${err instanceof Error ? err.message : String(err)}`
          );
        });
      },
      selfUserId: this.ai.account.id,
      postNotPublic: config.posting.forceNonPublic,
      defaultPostVisibility: config.posting.defaultVisibility,
      safety: this.safetyController,
      eventBus: this.eventBus,
      getKiatsuSummary: () => {
        const kiatsuMod = this.ai.modules.find((m) => m.name === 'kiatsu') as
          | {
              getCurrentPressureSummary?: () => {
                locationName?: string;
                delta3h: number | null;
                alerting: boolean;
                observedAtLocal: string | null;
              } | null;
            }
          | undefined;
        const summary = kiatsuMod?.getCurrentPressureSummary?.();
        if (!summary || summary.delta3h == null) return null;
        const loc = summary.locationName ?? '設定地点';
        const sign = summary.delta3h >= 0 ? '+' : '';
        const status = summary.alerting ? '低気圧注意・急降下中' : '通常範囲';
        return `${loc}の直近3時間気圧変化: ${sign}${summary.delta3h.toFixed(1)}hPa（${status}）`;
      },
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
        allowPoll: config.aichat?.wander?.allowPoll,
        maxPollsPerDay: config.aichat?.wander?.maxPollsPerDay,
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
      safety: this.safetyController,
      stateStore: createReactionFollowUpStateStore(
        path.join(memoryDir, 'aichat-reaction-followup.json'),
        { log: (m) => this.log(m) }
      ),
      config: config.aichat?.reactionFollowUp,
      log: (m) => this.log(m),
    });

    // セッションTTLと起動時孤立コンテキストの掃除
    this.sessionLifecycle.sweepOrphanContexts();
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
    if (
      !this.safetyController.isFeatureEnabled('reactionFollowUp') ||
      this.safetyController.isCircuitOpen()
    ) {
      return;
    }
    if (this.safetyController.isDryRun()) {
      this.safetyController.logDryRunAction('reactionFollowUp', {
        notificationId: notification.id,
      });
      return;
    }
    void this.reactionFollowUp.handleNotification(notification).catch((err) => {
      const errMsg = err instanceof Error ? err.message : String(err);
      this.safetyController.recordGuardrailTrip(
        'reaction_followup_error',
        errMsg
      );
      this.log(`リアクション通知処理エラー: ${errMsg}`);
    });
  }

  private async runLegacyMemoryImport(memoryDir: string): Promise<void> {
    if (!this.memoryStore) return;
    const current = await this.memoryStore.load();
    if (current.legacyImportCompletedAt != null) return;

    const imported: import('./memory/types.js').MemoryEntry[] = [];
    let retryableReadFailure = false;
    const readLegacyJson = async (fileName: string): Promise<unknown> => {
      try {
        return JSON.parse(
          await readFile(path.join(memoryDir, fileName), 'utf8')
        );
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
          retryableReadFailure = true;
          this.log(`legacy memory migration source read failed: ${fileName}`);
        }
        return null;
      }
    };

    const legacyMemory = readLegacyJson('memory.json');
    const affinityMemory = readLegacyJson('aichat-affinity.json');
    const legacyMemoryJson = await legacyMemory;
    if (legacyMemoryJson != null) {
      imported.push(...migrateLegacyAichatMemory(legacyMemoryJson));
    }
    const affinityJson = (await affinityMemory) as {
      users?: Record<string, { userId?: string; notes?: string }>;
    } | null;
    if (affinityJson != null) {
      imported.push(...migrateAffinityNotes(affinityJson.users ?? {}));
    }

    const result = await this.memoryStore.upsertEntries(imported);
    if (!retryableReadFailure) {
      await this.memoryStore.markLegacyImportCompleted();
    }
    if (imported.length > 0) {
      this.log(
        `legacy memory migration: candidates=${imported.length} inserted=${result.inserted} confirmed=${result.confirmed} superseded=${result.superseded}`
      );
      const userIds = [
        ...new Set(
          imported
            .filter(
              (entry) =>
                entry.userId &&
                entry.status === 'active' &&
                entry.scope !== 'bot'
            )
            .map((entry) => entry.userId as string)
        ),
      ];
      for (const userId of userIds) {
        await this.memoryExtractor
          ?.regenerateProfileSummary(userId)
          .catch(() => {
            // summary生成失敗時もentry参照は動くため起動を止めない
          });
      }
    }
  }

  private async extractSessionMemory(
    session: AiChatHist,
    reason: 'expired' | 'interval'
  ): Promise<void> {
    if (!this.memoryStore || !this.memoryExtractor) return;
    if (config.aichat?.memory?.writeEnabled === false) return;
    const userId = session.ownerUserId ?? session.chatUserId;
    const history = session.history ?? [];
    if (!userId || history.length === 0) return;

    const sessionKey = session.sessionId ?? session.postId;
    const historyEntryCount = session.historyEntryCount ?? history.length;
    const extractedHistoryLength =
      await this.memoryStore.getExtractionHistoryLength(sessionKey);
    if (extractedHistoryLength >= historyEntryCount) return;

    const userTurns = history.filter(
      (item) => item.role === 'user' && item.contextOnly !== true
    ).length;
    const minUserTurns = config.aichat?.memory?.extractionMinUserTurns ?? 2;
    if (userTurns < minUserTurns) return;

    if (reason === 'interval') {
      const intervalTurns = config.aichat?.memory?.extractionTurnInterval ?? 4;
      if (historyEntryCount - extractedHistoryLength < intervalTurns * 2)
        return;
    }

    if (this.memoryExtractionInFlight.has(sessionKey)) return;
    this.memoryExtractionInFlight.add(sessionKey);
    try {
      const affinityEntry = await this.affinityStore.getEntry(
        { id: userId, username: userId },
        { isMaster: false }
      );
      if (
        affinityEntry.optedOut ||
        (await this.memoryStore.isMemoryOptedOut(userId))
      ) {
        await this.memoryStore.markExtracted(sessionKey, historyEntryCount);
        return;
      }

      const result = await this.memoryExtractor.extractFromSession({
        userId,
        sessionKey,
        history,
        visibility:
          session.isChat !== true && session.visibility === 'public'
            ? 'public'
            : 'private',
        minUserTurns,
        progressCursor: historyEntryCount,
        noteIds: [
          session.originalNoteId ??
            (session.fromMention ? session.postId : undefined),
        ].filter((id): id is string => typeof id === 'string'),
      });
      if (result.candidates > 0 || result.inserted > 0) {
        this.log(
          `memory extraction: reason=${reason} candidates=${result.candidates} accepted=${result.accepted} inserted=${result.inserted} confirmed=${result.confirmed} superseded=${result.superseded}`
        );
      }
    } finally {
      this.memoryExtractionInFlight.delete(sessionKey);
    }
  }

  private async maybeExtractSessionMemory(session: AiChatHist): Promise<void> {
    await this.extractSessionMemory(session, 'interval').catch(
      (err: unknown) => {
        this.log(
          `memory extraction failed: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    );
  }

  @bindThis
  private sweepExpiredSessions(): void {
    this.sessionLifecycle.sweepExpiredSessions();
  }

  @bindThis
  private async genTextDetailed(
    aiChat: AiChat,
    files: Base64File[],
    msg?: Message,
    runtimeOptions?: GenTextRuntimeOptions
  ) {
    this.step2Audit.pruneToolReactedNoteIds();
    return this.generator.genTextDetailed(aiChat, files, msg, runtimeOptions);
  }

  private async genTextWithMetadata(aiChat: AiChat, files: Base64File[]) {
    const res = await this.genTextDetailed(aiChat, files);
    if (res == null || 'error' in res) return res;
    return `${res.text}${res.metadataSuffix}`;
  }

  @bindThis
  private isFollowing(userId: string): Promise<boolean> {
    return this.ai.relationship.isFollowing(userId);
  }

  @bindThis
  private isMasterUser(msg: Message): boolean {
    return this.ai.relationship.isMaster(msg.user);
  }

  private async resolveMemoryToolUser(
    reference: string
  ): Promise<{ userId: string; acct?: string } | null> {
    const cleaned = reference
      .trim()
      .replace(/^`+|`+$/g, '')
      .replace(/[。、,，\s]+$/g, '');
    if (!cleaned) return null;

    const affinityFallback = () =>
      this.affinityStore.resolveUserReference(reference);
    const mention = /^@?([A-Za-z0-9_]+)(?:@([A-Za-z0-9][A-Za-z0-9.-]*))?$/.exec(
      cleaned
    );

    // acct/ID指定では現在のMisskeyユーザーを優先する。削除済み等で解決できない場合だけ、
    // 過去に覚えたユーザーへの参照としてaffinity/memoryへfallbackする。
    const directId = cleaned.startsWith('id:') ? cleaned.slice(3) : cleaned;
    if (/^[a-z0-9][a-z0-9_-]{5,}$/i.test(directId) && !cleaned.includes('@')) {
      try {
        const user = await this.ai.api<{
          id: string;
          username: string;
          host?: string | null;
        }>('users/show', { userId: directId });
        return { userId: user.id, acct: normalizeAcct(user) };
      } catch {
        // IDではなく長めのusernameだった可能性があるため、mention解釈へ進む。
      }
    }

    if (mention) {
      try {
        const user = await this.ai.api<{
          id: string;
          username: string;
          host?: string | null;
        }>('users/show', {
          username: mention[1],
          ...(mention[2] ? { host: mention[2] } : {}),
        });
        return { userId: user.id, acct: normalizeAcct(user) };
      } catch {
        // APIで現在ユーザーを解決できない場合だけ、既知の過去データへ進む。
      }
    }

    if (/^[a-z0-9][a-z0-9_-]{5,}$/i.test(directId) && this.memoryStore) {
      const entries = await this.memoryStore.getEntries();
      const memoryOwned = entries.find(
        (entry) => entry.userId?.toLowerCase() === directId.toLowerCase()
      )?.userId;
      if (memoryOwned) return { userId: memoryOwned };
    }

    return await affinityFallback();
  }

  private checkPreLlmIgnore(msg: Message): Promise<boolean> {
    return shouldIgnoreBeforeLlm(msg, {
      isMaster: this.isMasterUser(msg),
      affinityStore: this.affinityStore,
      lookupFriend: (userId) => this.ai.lookupFriend(userId),
    });
  }

  private runStep2Audit(
    msg: Message,
    userText: string,
    isMaster: boolean,
    turnSeq: number,
    options: { react: boolean }
  ): Promise<string | null> {
    return this.step2Audit.runBackgroundAudit(
      msg,
      userText,
      isMaster,
      turnSeq,
      options
    );
  }

  private subscribeUserNoteAsContext(
    sessionId: string,
    msg: Message,
    data?: unknown
  ): void {
    if (msg.isChat) return;
    const baseData =
      data != null && typeof data === 'object'
        ? (data as Record<string, unknown>)
        : {};
    this.subscribeReply(sessionId, false, msg.id, {
      ...baseData,
      sessionId,
    });
  }

  private async handleConfirmedMisskeyAction(
    targetHist: AiChatHist,
    msg: Message
  ): Promise<HandlerResult | null> {
    if (this.ai.relationship.isVerifiedMasterUserId?.(msg.user) !== true) {
      return null;
    }
    const decision = consumePendingMisskeyActionConfirmation(
      msg.userId,
      msg.extractedText,
      Date.now(),
      msg.replyId ?? undefined,
      !msg.isChat
    );
    if (!decision) return null;

    const subscribeConfirmationReply = (replyNote: unknown): void => {
      if (msg.isChat || !targetHist.sessionId) return;
      const replyId =
        replyNote != null && typeof replyNote === 'object'
          ? (replyNote as { id?: unknown }).id
          : undefined;
      if (typeof replyId !== 'string') return;
      this.subscribeReply(targetHist.sessionId, false, replyId, {
        sessionId: targetHist.sessionId,
      });
    };

    if (decision.action === 'cancel') {
      const replyNote = await msg
        .reply('確認待ちだったMisskey操作をキャンセルしました。', {
          immediate: true,
        })
        .catch(() => undefined);
      subscribeConfirmationReply(replyNote);
      return { reaction: FALLBACK_REACTION };
    }

    const runtime = this.capabilityRegistry.createRuntime(
      {
        ai: this.ai,
        msg,
        isMaster: this.isMasterUser(msg),
        isVerifiedMasterUserId: true,
        isConfirmedWriteAction: true,
        log: (m) => this.log(m),
      },
      {
        maxActionsPerTurn: Math.max(
          decision.pending.items.length,
          config.aichat.orchestrator?.maxActionsPerTurn ?? 2
        ),
      }
    );

    const executions: Array<{ status: string; summary: string }> = [];
    for (const item of decision.pending.items) {
      const rawResult = await runtime.execute({
        id: `confirmed-${randomUUID()}`,
        type: 'function',
        function: {
          name: item.capabilityName,
          arguments: JSON.stringify(item.args),
        },
      });

      let status = 'error';
      let summary = '実行結果を解釈できませんでした。';
      try {
        const parsed = JSON.parse(rawResult) as {
          status?: string;
          summary?: string;
        };
        status = parsed.status ?? status;
        summary = parsed.summary ?? summary;
      } catch {
        summary = rawResult.startsWith('Error:')
          ? rawResult.replace(/^Error:\s*/, '')
          : rawResult;
      }
      executions.push({ status, summary });
    }

    const failureCount = executions.filter(
      (execution) => execution.status !== 'ok'
    ).length;
    const prefix =
      failureCount === 0
        ? `「${MISSKEY_ACTION_CONFIRM_TEXT}」を受け付けたため、確認済みのMisskey操作を実行しました。`
        : `確認済みのMisskey操作のうち ${executions.length - failureCount} 件を実行し、${failureCount} 件は実行できませんでした。`;
    const details = executions
      .map((execution, index) => `${index + 1}. ${execution.summary}`)
      .join('\n');
    const replyNote = await msg
      .reply(`${prefix}\n${details}`, { immediate: true })
      .catch(() => undefined);
    subscribeConfirmationReply(replyNote);
    return { reaction: failureCount === 0 ? FALLBACK_REACTION : null };
  }

  private async executeChatTurn(
    targetHist: AiChatHist,
    msg: Message,
    options: {
      turnNotice?: string;
      discardIfUnanswered?: boolean;
      mergedText?: string;
      sessionLockKey?: string;
    } = {}
  ): Promise<HandlerResult> {
    // ユーザー発言自体が活動なので、LLM応答を待たずに期限を延長する。
    // 長い生成中にスイーパーが進行中セッションを削除するのを防ぐ。
    targetHist.expiresAt = Date.now() + TIMEOUT_TIME;

    const confirmedActionResult = await this.handleConfirmedMisskeyAction(
      targetHist,
      msg
    );
    if (confirmedActionResult != null) return confirmedActionResult;

    const discardUnansweredSession = () => {
      if (!options.discardIfUnanswered || !targetHist.sessionId) return;
      const stored = this.history.findBySessionId(targetHist.sessionId);
      if (stored) this.history.remove(stored);
      this.sessionLifecycle.unsubscribeSession(
        targetHist,
        targetHist.sessionId
      );
    };

    const turnKey =
      options.sessionLockKey ??
      targetHist.sessionId ??
      (msg.isChat ? `chat:${msg.userId}` : msg.id);
    const turnSeq = this.affinityStore.issueTurnSeq(msg.user);

    this.presenceSignaler.startThinking(msg.id, msg.isChat);
    let result: Awaited<ReturnType<ChatHandler['handle']>>;
    try {
      const outcome = await this.turnController.runAbortableGeneration(
        turnKey,
        (signal, markCommitting) =>
          this.chatHandler.handle(targetHist, msg, {
            turnNotice: options.turnNotice,
            mergedText: options.mergedText,
            abortSignal: signal,
            onToolCallStart: (toolName) =>
              this.presenceSignaler.onToolCallStart(
                msg.id,
                msg.isChat,
                toolName
              ),
            onCommitting: markCommitting,
          })
      );
      result =
        outcome.status === 'aborted' ? { status: 'aborted' } : outcome.value;
    } catch (err: unknown) {
      await this.presenceSignaler.clearPresenceReaction(msg.id);
      throw err;
    } finally {
      this.presenceSignaler.stopThinkingTimer(msg.id);
    }

    if (result.status === 'parent_deleted') {
      await this.presenceSignaler.clearPresenceReaction(msg.id);
      discardUnansweredSession();
      return { reaction: null, immediate: true };
    }

    if (result.status === 'aborted') {
      await this.presenceSignaler.clearPresenceReaction(msg.id);
      // 後続の割り込みターンが待機中ならセッションを破棄せず引き継ぐ
      const hasSupersedingTurn =
        this.sessionLifecycle.hasActiveOrQueuedTurn(turnKey) ||
        this.turnController.isBusy(turnKey);
      if (!hasSupersedingTurn) {
        discardUnansweredSession();
      }
      return { reaction: null, immediate: true };
    }

    if (result.status === 'failed') {
      await this.presenceSignaler.clearPresenceReaction(msg.id);
      discardUnansweredSession();
      return { reaction: null, immediate: true };
    }

    if (result.status === 'ignored') {
      await this.presenceSignaler.clearPresenceReaction(msg.id);
      discardUnansweredSession();
      void this.runStep2Audit(msg, result.userText, result.isMaster, turnSeq, {
        react: false,
      });
      return { reaction: null, immediate: true };
    }

    if (result.status === 'react_only') {
      discardUnansweredSession();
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
      const reaction = await this.step2Audit.resolveReactOnlyReaction(
        msg,
        result.userText,
        result.isMaster,
        turnSeq
      );
      if (this.presenceSignaler.hasActivePresence(msg.id)) {
        await this.presenceSignaler.replaceWithFinalReaction(
          msg.id,
          reaction,
          async (emoji) => {
            await this.ai.reactions.react(msg.id, emoji, msg.friend);
          }
        );
        return { reaction: null, immediate: true };
      }
      return { reaction };
    }

    // 通常返信: ai.ts 側のデフォルト 'love' を抑止し、Step 2 が非同期でリアクションする
    void this.runStep2Audit(msg, result.userText, result.isMaster, turnSeq, {
      react: !msg.isChat,
    });
    void this.maybeExtractSessionMemory(targetHist);
    return { reaction: null, immediate: true };
  }

  private async startNewConversation(
    msg: Message,
    options: { isFallbackMention: boolean }
  ): Promise<boolean | HandlerResult> {
    return this.sessionLifecycle.runIfNotInFlight<boolean | HandlerResult>(
      msg.id,
      { reaction: null, immediate: true },
      async () => {
        const memoryCommandResult = await handleMemoryCommand(msg, {
          memoryStore: this.memoryStore,
          affinityStore: this.affinityStore,
          log: (m) => this.log(m),
        });
        if (memoryCommandResult) return memoryCommandResult;

        const engagementResult = await handleEngagementCommand(msg, {
          affinityStore: this.affinityStore,
          lookupFriend: (userId) => this.ai.lookupFriend(userId),
          log: (m) => this.log(m),
        });
        if (engagementResult) return engagementResult;

        if (await this.checkPreLlmIgnore(msg)) {
          this.log(
            `応答停止/好感度しきい値のため応答をスキップ: ${msg.userId}`
          );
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

        const noteSessionId = randomUUID();
        const sessionKey = msg.isChat ? `chat:${msg.userId}` : noteSessionId;
        return await this.sessionLifecycle.runWithSessionLock(
          sessionKey,
          async () => {
            if (msg.isChat) {
              const exist = this.history.findChat(msg.userId);
              if (exist != null) {
                return await this.executeChatTurn(exist, msg);
              }
            } else {
              const exist = await findExistingHistoryInChain(
                this.ai.api,
                this.history,
                msg.id,
                'notes/conversation'
              );
              if (exist != null) return false;
            }

            const nowMs = Date.now();
            const current: AiChatHist = {
              sessionId: msg.isChat ? randomUUID() : noteSessionId,
              postId: msg.id,
              createdAt: nowMs,
              updatedAt: nowMs,
              expiresAt: nowMs + TIMEOUT_TIME,
              type: TYPE_AICHAT,
              fromMention: true,
              isFallbackMention: options.isFallbackMention,
              isChat: msg.isChat,
              visibility: msg.isChat ? 'specified' : msg.visibility,
              chatUserId: msg.isChat ? msg.userId : undefined,
              ownerUserId: msg.userId,
            };

            if (msg.quoteId) {
              const quoted = await fetchQuotedNoteContext(
                this.ai.api,
                msg.quoteId,
                (m) => this.log(m)
              );
              if (quoted.historyItem) {
                current.history = [quoted.historyItem];
              }
              if (quoted.quotedFiles) {
                current.quotedFiles = quoted.quotedFiles;
              }
            }

            current.timelineContext = await fetchInitialTimelineContext(
              this.ai.api,
              msg,
              (m) => this.log(m)
            );

            // 返信生成中にユーザーが自分のノートへ連続リプライをぶら下げても拾えるように、
            // bot返信だけでなく入力ノート自体も同じ会話コンテキストへ登録する。
            if (current.sessionId) {
              this.subscribeUserNoteAsContext(current.sessionId, msg);
            }

            // 初回生成中の割り込みも同じセッションへ乗せるため、応答完了を待たずに
            // セッションを永続化する。失敗時は期限切れ掃除に任せる。
            this.history.insert(current);
            const storedCurrent = current.sessionId
              ? (this.history.findBySessionId(current.sessionId) ?? current)
              : current;

            return await this.executeChatTurn(storedCurrent, msg, {
              discardIfUnanswered: true,
            });
          }
        );
      }
    );
  }

  @bindThis
  private async mentionHook(msg: Message) {
    // モジュール名（aichat）に加えて aiName（例: ツナ）でも起動できるようにする。
    // 判定は先頭のアカウントメンションを除いた本文に対して行う。
    // ノート全体を見ると、botのユーザー名がaiNameと一致する場合に
    // `@bot remind 〜` 等の他モジュールのコマンドまで横取りしてしまう。
    const keywords = [this.name, ...(config.bot.names ?? [])];
    const isBareLeadingBotMention =
      msg.text != null &&
      msg.extractedText === '' &&
      hasLeadingMentionOf(
        msg.text,
        this.ai.account.username,
        new URL(config.server.host).host
      );
    if (
      !isBareLeadingBotMention &&
      !includes(commandTextWithoutLeadingMentions(msg), keywords)
    ) {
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

    return this.sessionLifecycle.runIfNotInFlight<boolean | HandlerResult>(
      msg.id,
      { reaction: null, immediate: true },
      async () => {
        const ctxData = (data ?? {}) as {
          sessionId?: string;
        };
        const sessionId = ctxData.sessionId ?? key ?? undefined;
        const lockKey =
          sessionId ?? (msg.isChat ? `chat:${msg.userId}` : msg.id);
        const interruptedByActiveTurn =
          this.sessionLifecycle.hasActiveOrQueuedTurn(lockKey);

        // bot返信ではなくユーザー発言へぶら下がる連続リプライも、同じ会話の入力として拾う。
        // セッションロックを待つ前に登録しないと、生成中の割り込みを取りこぼす。
        if (!msg.isChat) {
          const anchorSession = this.sessionLifecycle.findContextSession(
            sessionId,
            msg
          );
          const anchorSessionId = anchorSession?.sessionId ?? sessionId;
          if (anchorSessionId) {
            this.subscribeUserNoteAsContext(anchorSessionId, msg, data);
          }
        }

        const convCfg = config.aichat?.conversation;
        const coalesceWindowMs = convCfg?.coalesceWindowMs ?? 0;
        const coalesceMaxWaitMs = convCfg?.coalesceMaxWaitMs ?? 6000;
        const maxAbortRetries = convCfg?.maxAbortRetries ?? 2;
        const coalesceEnabled =
          this.safetyController.isFeatureEnabled('coalesceInterrupt');

        if (
          coalesceEnabled &&
          interruptedByActiveTurn &&
          this.turnController.getPhase(lockKey) === 'GENERATING'
        ) {
          this.turnController.tryAbortGenerating(lockKey, maxAbortRetries);
        }

        let effectiveMsg = msg;
        let coalescedMergedText: string | undefined;
        if (coalesceEnabled && coalesceWindowMs > 0) {
          const batch = await this.turnController.collectOrCoalesce(
            lockKey,
            msg,
            {
              coalesceWindowMs,
              coalesceMaxWaitMs,
              maxAbortRetries,
            }
          );
          if (batch == null) {
            return { reaction: null, immediate: true };
          }
          effectiveMsg = batch.latestMessage;
          if (batch.wasCoalesced) {
            coalescedMergedText = batch.mergedText;
          }
        }

        return await this.sessionLifecycle.runWithSessionLock(
          lockKey,
          async () => {
            const msg = effectiveMsg;
            const memoryCommandResult = await handleMemoryCommand(msg, {
              memoryStore: this.memoryStore,
              affinityStore: this.affinityStore,
              log: (m) => this.log(m),
            });
            if (memoryCommandResult) return memoryCommandResult;

            const engagementResult = await handleEngagementCommand(msg, {
              affinityStore: this.affinityStore,
              lookupFriend: (userId) => this.ai.lookupFriend(userId),
              log: (m) => this.log(m),
            });
            if (engagementResult) return engagementResult;

            // チャットモードで終了コマンドが送られた場合。
            // 進行中ターンと同じセッションロックを取ってから履歴を削除する。
            if (isChatEndCommand(msg)) {
              const endingSession =
                (sessionId ? this.history.findBySessionId(sessionId) : null) ??
                this.history.findChat(msg.userId);
              if (
                endingSession != null &&
                endingSession.ownerUserId === msg.userId
              ) {
                void this.extractSessionMemory(endingSession, 'expired').catch(
                  (err: unknown) => {
                    this.log(
                      `memory extraction on chat end failed: ${err instanceof Error ? err.message : String(err)}`
                    );
                  }
                );
                this.history.remove(endingSession);
                this.sessionLifecycle.unsubscribeSession(endingSession, key);
                await msg
                  .reply(
                    '藍チャットを終了しました。また何かあればお声がけくださいね！'
                  )
                  .catch(() => {});
                return { reaction: FALLBACK_REACTION };
              }
            }

            const exist = this.sessionLifecycle.findContextSession(
              sessionId,
              msg
            );
            if (exist == null) {
              this.log('conversation context is not found; cleaning up.');
              if (key != null) this.unsubscribeReply(key);
              return false;
            }

            const nowMs = Date.now();
            const expiresAt = exist.expiresAt ?? exist.createdAt + TIMEOUT_TIME;
            if (nowMs >= expiresAt) {
              this.log('conversation context expired; cleaning up.');
              void this.extractSessionMemory(exist, 'expired').catch(
                (err: unknown) => {
                  this.log(
                    `memory extraction on expired context failed: ${err instanceof Error ? err.message : String(err)}`
                  );
                }
              );
              this.sessionLifecycle.unsubscribeSession(exist, key);
              this.history.remove(exist);
              return false;
            }

            if (await this.checkPreLlmIgnore(msg)) {
              const ownsSession =
                exist.ownerUserId === msg.userId ||
                (msg.isChat && exist.chatUserId === msg.userId);
              if (ownsSession) {
                this.sessionLifecycle.unsubscribeSession(exist, key);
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

            const resolution = this.sessionLifecycle.resolveReplySession(
              exist,
              msg,
              { preferLinearContinuation: interruptedByActiveTurn }
            );
            if (resolution.status === 'snapshot_missing') {
              return { reaction: null, immediate: true };
            }

            if (resolution.isBranch) {
              resolution.session.timelineContext =
                await fetchInitialTimelineContext(this.ai.api, msg, (m) =>
                  this.log(m)
                );
            }

            const executeResolvedTurn = async () => {
              let executionSession = resolution.session;
              let discardIfUnanswered = false;
              if (
                resolution.isBranch &&
                executionSession.sessionId &&
                this.history.findBySessionId(executionSession.sessionId) == null
              ) {
                // 分岐直後の生成中割り込みも拾えるよう、初回セッションと同じく先に永続化する。
                this.history.insert(executionSession);
                discardIfUnanswered = true;
                executionSession =
                  this.history.findBySessionId(executionSession.sessionId) ??
                  executionSession;
              }

              // 分岐した場合は、分岐前セッションIDで先行登録した入力ノートのコンテキストを
              // 実際に応答するセッションへ張り替える。
              if (executionSession.sessionId) {
                this.subscribeUserNoteAsContext(
                  executionSession.sessionId,
                  msg,
                  data
                );
              }

              const turnNotices: string[] = [];
              if (interruptedByActiveTurn) {
                turnNotices.push(INTERRUPTED_REPLY_NOTICE);
              }
              if (resolution.isUserNoteReply || resolution.isOldTurnReply) {
                turnNotices.push(THREAD_REPLY_NOTICE);
              }

              return await this.executeChatTurn(executionSession, msg, {
                turnNotice:
                  turnNotices.length > 0 ? turnNotices.join('\n') : undefined,
                discardIfUnanswered,
                mergedText: coalescedMergedText,
                sessionLockKey:
                  resolution.isBranch && executionSession.sessionId
                    ? executionSession.sessionId
                    : lockKey,
              });
            };

            if (resolution.isBranch && resolution.session.sessionId) {
              // 分岐セッションの初回生成も後続入力と直列化する。
              // 新規IDのロックなので、外側の親セッションロックとデッドロックしない。
              return await this.sessionLifecycle.runWithSessionLock(
                resolution.session.sessionId,
                executeResolvedTurn
              );
            }
            return await executeResolvedTurn();
          }
        );
      }
    );
  }

  @bindThis
  private async autoNote() {
    await postAutoNote({
      log: (message) => this.log(message),
      genText: (aiChat, files) => this.genTextWithMetadata(aiChat, files),
      post: (options) => this.ai.post(options),
    });
  }

  @bindThis
  private async keywordComposition() {
    await maybePostKeywordComposition({
      log: (message) => this.log(message),
      genText: (aiChat, files) => this.genTextWithMetadata(aiChat, files),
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

  @bindThis
  private async timeoutCallback(data: unknown) {
    this.sessionLifecycle.handleLegacyTimeout(data);
  }
}
