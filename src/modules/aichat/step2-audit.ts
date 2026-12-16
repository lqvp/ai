import config from '@/config/index.js';
import type Friend from '@/friend.js';
import type Message from '@/message.js';
import type { AffinityStore } from './affinity-store.js';
import { FALLBACK_REACTION } from './constants.js';
import type { EmojiCatalog } from './emoji-catalog.js';
import { auditInteraction } from './interaction-auditor.js';
import type { FinalReactionReplacement } from './presence-signaler.js';
import type { PromptTemplateLoader } from './prompt-templates.js';

const TOOL_REACTED_TTL_MS = 3_600_000;

export type Step2AuditDeps = {
  affinityStore: AffinityStore;
  emojiCatalog: EmojiCatalog;
  promptTemplateLoader: PromptTemplateLoader;
  lookupFriend: (userId: string) => { love?: number } | null;
  react: (
    noteId: string,
    reaction: string,
    friend?: Friend | null
  ) => Promise<boolean>;
  replaceReaction?: (
    noteId: string,
    nextEmoji: string | null,
    createReaction: (emoji: string) => Promise<void>
  ) => Promise<FinalReactionReplacement>;
  log: (message: string) => void;
};

/**
 * Step 2（背景監査・リアクション決定）の実行と
 * LLMツールによる既リアクション済みノートの重複防止を担う。
 */
export class Step2AuditCoordinator {
  private readonly toolReactedNoteIds = new Map<string, number>();
  private readonly recentReactions: string[] = [];

  constructor(private readonly deps: Step2AuditDeps) {}

  public markToolReacted(noteId: string, nowMs = Date.now()): void {
    this.toolReactedNoteIds.set(noteId, nowMs);
  }

  public pruneToolReactedNoteIds(nowMs = Date.now()): void {
    for (const [id, ts] of this.toolReactedNoteIds) {
      if (nowMs - ts > TOOL_REACTED_TTL_MS) {
        this.toolReactedNoteIds.delete(id);
      }
    }
  }

  public async auditAndUpdateAffinity(
    msg: Message,
    userText: string,
    isMaster: boolean,
    turnSeq: number,
    options: { allowReaction: boolean }
  ): Promise<string | null> {
    const friend = this.deps.lookupFriend(msg.userId);
    const entry = await this.deps.affinityStore.getEntry(msg.user, {
      isMaster,
      initialLoveSeed: friend?.love,
    });

    const isRemote = msg.user.host != null;
    const palette = options.allowReaction
      ? await this.deps.emojiCatalog.selectPalette(userText, {
          isRemoteNote: isRemote,
          recentEmojis: this.recentReactions,
          maxCount: 25,
        })
      : [];

    const auditSystemPrompt =
      await this.deps.promptTemplateLoader.load('interaction-audit');
    const audit = await auditInteraction({
      systemPrompt: auditSystemPrompt,
      userText,
      currentNote: entry.notes,
      currentScore: entry.score,
      isMaster,
      emojiPalette: palette,
      // memory の永続化は structured memory 側へ分離し、affinity notes はlegacy read-onlyにする
      allowNoteUpdate: false,
      allowReaction: options.allowReaction,
      log: this.deps.log,
    });

    if (config.aichat?.affinity?.enabled !== false) {
      try {
        await this.deps.affinityStore.applyInteractionUpdate({
          user: msg.user,
          isMaster,
          delta: audit.delta,
          note: null,
          userText,
          source: 'chat',
          turnSeq,
          initialLoveSeed: friend?.love,
        });
      } catch (err: unknown) {
        // 破損ファイルの保全を優先しつつ、保存失敗だけで
        // リアクション選択まで止めない。
        this.deps.log(
          `好感度更新をスキップしました: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    if (!options.allowReaction) return null;
    return this.deps.emojiCatalog.validateReaction(audit.reaction, {
      isRemoteNote: isRemote,
      fallback: FALLBACK_REACTION,
    });
  }

  public async runBackgroundAudit(
    msg: Message,
    userText: string,
    isMaster: boolean,
    turnSeq: number,
    options: { react: boolean }
  ): Promise<string | null> {
    const clearLingeringPresence = async () => {
      if (!msg.isChat && !this.toolReactedNoteIds.has(msg.id)) {
        await this.deps.replaceReaction?.(msg.id, null, async () => {});
      }
    };
    if (config.aichat?.audit?.enabled === false) {
      await clearLingeringPresence();
      return null;
    }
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
      if (!allowReaction || !validated) {
        await clearLingeringPresence();
        return null;
      }

      if (this.deps.replaceReaction) {
        let finalApplied: string | null = null;
        const replacement = await this.deps.replaceReaction(
          msg.id,
          validated,
          async (emoji) => {
            const reacted = await this.deps.react(msg.id, emoji, msg.friend);
            if (reacted) {
              finalApplied = emoji;
              return;
            }
            if (emoji.startsWith(':')) {
              const fallbackReacted = await this.deps.react(
                msg.id,
                FALLBACK_REACTION,
                msg.friend
              );
              if (fallbackReacted) finalApplied = FALLBACK_REACTION;
            }
          }
        );
        if (finalApplied == null && replacement === 'already-present') {
          finalApplied = validated;
        }
        if (finalApplied != null) this.rememberReaction(finalApplied);
        return finalApplied;
      }

      const reacted = await this.deps.react(msg.id, validated, msg.friend);
      if (!reacted && validated.startsWith(':')) {
        const fallbackReacted = await this.deps.react(
          msg.id,
          FALLBACK_REACTION,
          msg.friend
        );
        if (!fallbackReacted) return null;
        this.rememberReaction(FALLBACK_REACTION);
        return FALLBACK_REACTION;
      }
      if (!reacted) return null;
      this.rememberReaction(validated);
      return validated;
    } catch (err: unknown) {
      this.deps.log(
        `Step2監査処理エラー: ${err instanceof Error ? err.message : String(err)}`
      );
      await clearLingeringPresence();
      return null;
    }
  }

  public async resolveReactOnlyReaction(
    msg: Message,
    userText: string,
    isMaster: boolean,
    turnSeq: number
  ): Promise<string> {
    if (config.aichat?.audit?.enabled === false) {
      this.rememberReaction(FALLBACK_REACTION);
      return FALLBACK_REACTION;
    }
    try {
      const validated = await this.auditAndUpdateAffinity(
        msg,
        userText,
        isMaster,
        turnSeq,
        { allowReaction: !this.toolReactedNoteIds.has(msg.id) }
      );
      const reaction = validated ?? FALLBACK_REACTION;
      this.rememberReaction(reaction);
      return reaction;
    } catch (err: unknown) {
      this.deps.log(
        `Step2(react_only)監査エラー: ${err instanceof Error ? err.message : String(err)}`
      );
      this.rememberReaction(FALLBACK_REACTION);
      return FALLBACK_REACTION;
    }
  }

  private rememberReaction(reaction: string): void {
    this.recentReactions.push(reaction);
    if (this.recentReactions.length > 8) this.recentReactions.shift();
  }
}
