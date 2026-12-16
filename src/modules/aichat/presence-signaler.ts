export type PresenceReactionConfig = {
  enabled?: boolean;
  /** 思考中リアクションを付与する待機閾値（ms、既定: 2200） */
  delayMs?: number;
  /** 通常思考中リアクション（既定: 👀） */
  thinkingEmoji?: string;
  /** Web検索・MCP・調査系ツール実行時のリアクション（既定: 🔍） */
  searchingEmoji?: string;
};

export type FinalReactionReplacement =
  | 'already-present'
  | 'create-attempted'
  | 'none';

export type PresenceSignalerDeps = {
  api: <T>(endpoint: string, param?: Record<string, unknown>) => Promise<T>;
  isEnabled: () => boolean;
  getConfig: () => PresenceReactionConfig | undefined;
  log?: (message: string) => void;
};

const SEARCH_TOOL_PATTERN =
  /^(?:kagi_|exa_|web_source_read|misskey_search|mcp__|weather_|kiatsu_)/i;

/**
 * ツール実行や長考時に「確認・調査中」の微細なリアクションを出し、
 * 完了後の感情リアクション付与（Step 2）と衝突しないよう差し替えを一元化する（P-03）。
 *
 * Misskeyは1ユーザー1ノートにつき1リアクション制約があるため、
 * ノート単位の直列キューと世代番号（epoch）で並行 create/delete 競合と取り残しを防ぐ。
 */
export class PresenceSignaler {
  /** 思考中リアクションを付与したノートID -> 付与済み絵文字 */
  private readonly activeReactions = new Map<string, string>();
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** ノート単位のリアクション操作直列化キュー */
  private readonly queues = new Map<string, Promise<void>>();
  /** clear/replace 発火時の世代番号（古い世代の apply は自動スキップ） */
  private readonly epochs = new Map<string, number>();

  constructor(private readonly deps: PresenceSignalerDeps) {}

  /** ターンの思考開始時に呼び出す。閾値超過で思考中リアクションを1回だけ付与する。 */
  public startThinking(noteId: string, isChat: boolean): void {
    if (isChat || !this.isAvailable()) return;
    this.cancelTimer(noteId);
    const epoch = this.epochs.get(noteId) ?? 0;
    const delayMs = this.deps.getConfig()?.delayMs ?? 2200;
    const emoji = this.deps.getConfig()?.thinkingEmoji ?? '👀';
    const timer = setTimeout(() => {
      this.timers.delete(noteId);
      void this.enqueue(noteId, () =>
        this.applyPresenceReaction(noteId, emoji, epoch)
      );
    }, delayMs);
    this.timers.set(noteId, timer);
  }

  /** ツール呼び出し開始時に呼び出す。調査系ツールなら即座に 🔍 等へ切り替える。 */
  public onToolCallStart(
    noteId: string,
    isChat: boolean,
    toolName: string
  ): void {
    if (isChat || !this.isAvailable()) return;
    if (!SEARCH_TOOL_PATTERN.test(toolName)) return;
    this.cancelTimer(noteId);
    const epoch = this.epochs.get(noteId) ?? 0;
    const emoji = this.deps.getConfig()?.searchingEmoji ?? '🔍';
    void this.enqueue(noteId, () =>
      this.applyPresenceReaction(noteId, emoji, epoch)
    );
  }

  /** 思考完了時にタイマーを停止する（リアクション自体は後続の差し替え/解除に任せる）。 */
  public stopThinkingTimer(noteId: string): void {
    this.cancelTimer(noteId);
  }

  /** 思考中リアクションが付与されていれば無音で解除する（`[[IGNORE]]` や中断時用）。 */
  public async clearPresenceReaction(noteId: string): Promise<void> {
    this.cancelTimer(noteId);
    this.bumpEpoch(noteId);
    await this.enqueue(noteId, async () => {
      const existing = this.activeReactions.get(noteId);
      if (!existing) return;
      this.activeReactions.delete(noteId);
      try {
        await this.deps.api('notes/reactions/delete', { noteId });
      } catch (err: unknown) {
        this.deps.log?.(
          `思考中リアクション解除をスキップしました: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });
  }

  /**
   * 思考中リアクションが付与されていた場合に `delete -> create` で安全に差し替える。
   * 思考中リアクションが付いていなければ通常のリアクション作成のみ行う。
   */
  public async replaceWithFinalReaction(
    noteId: string,
    nextEmoji: string | null,
    createReaction: (emoji: string) => Promise<void>
  ): Promise<FinalReactionReplacement> {
    this.cancelTimer(noteId);
    this.bumpEpoch(noteId);
    let replacement: FinalReactionReplacement = 'none';
    await this.enqueue(noteId, async () => {
      const prevEmoji = this.activeReactions.get(noteId);
      if (prevEmoji) {
        this.activeReactions.delete(noteId);
        if (nextEmoji === prevEmoji) {
          replacement = 'already-present';
          return;
        }
        try {
          await this.deps.api('notes/reactions/delete', { noteId });
        } catch (err: unknown) {
          this.deps.log?.(
            `思考中リアクション差し替え前の削除に失敗しました: ${err instanceof Error ? err.message : String(err)}`
          );
        }
      }
      if (!nextEmoji) return;
      replacement = 'create-attempted';
      try {
        await createReaction(nextEmoji);
      } catch (err: unknown) {
        this.deps.log?.(
          `最終リアクション付与に失敗しました: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    });
    return replacement;
  }

  public hasActivePresence(noteId: string): boolean {
    return this.activeReactions.has(noteId);
  }

  private isAvailable(): boolean {
    return this.deps.isEnabled() && this.deps.getConfig()?.enabled === true;
  }

  private bumpEpoch(noteId: string): number {
    const next = (this.epochs.get(noteId) ?? 0) + 1;
    this.epochs.set(noteId, next);
    return next;
  }

  private enqueue(noteId: string, task: () => Promise<void>): Promise<void> {
    const prev = this.queues.get(noteId) ?? Promise.resolve();
    const run = prev.then(task, task);
    const tail = run.finally(() => {
      if (this.queues.get(noteId) === tail) {
        this.queues.delete(noteId);
      }
    });
    this.queues.set(noteId, tail);
    return run;
  }

  private cancelTimer(noteId: string): void {
    const timer = this.timers.get(noteId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(noteId);
    }
  }

  private async applyPresenceReaction(
    noteId: string,
    emoji: string,
    expectedEpoch: number
  ): Promise<void> {
    if ((this.epochs.get(noteId) ?? 0) !== expectedEpoch) return;
    const current = this.activeReactions.get(noteId);
    if (current === emoji) return;
    try {
      if (current) {
        await this.deps.api('notes/reactions/delete', { noteId });
      }
      if ((this.epochs.get(noteId) ?? 0) !== expectedEpoch) return;
      await this.deps.api('notes/reactions/create', {
        noteId,
        reaction: emoji,
      });
      this.activeReactions.set(noteId, emoji);
    } catch (err: unknown) {
      this.deps.log?.(
        `思考中リアクション(${emoji})の付与をスキップしました: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
}
