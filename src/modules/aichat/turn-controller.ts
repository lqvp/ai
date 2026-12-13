import type Message from '@/message.js';
import { getHttpStatus } from '@/services/errors.js';

export type TurnPhase = 'IDLE' | 'COLLECTING' | 'GENERATING' | 'COMMITTING';

export type CoalesceConfig = {
  /** 連投合流の待機窓（ms）。0以下ならデバウンス無効（即時実行）。 */
  coalesceWindowMs: number;
  /** 句点なし・短文時の最大延長待機時間（ms）。 */
  coalesceMaxWaitMs: number;
  /** 1セッションで許可する連続Abort回数上限（Livelock防止、既定: 2）。 */
  maxAbortRetries: number;
};

export type MergedTurnBatch = {
  /** 最終的に返信先とする最新メッセージ */
  latestMessage: Message;
  /** 合流された全メッセージ（到着順） */
  messages: Message[];
  /** 生成中の割り込み中断によって再合成されたか */
  wasSuperseded: boolean;
  /** 複数ノートが1ターンに合流されたか */
  wasCoalesced: boolean;
  /** 合流されたテキスト（複数ノート時は改行連結） */
  mergedText: string;
};

type SessionTurnSlot = {
  generationPhase: 'IDLE' | 'GENERATING' | 'COMMITTING';
  collecting: boolean;
  pendingMessages: Message[];
  pendingResolvers: Array<(merged: boolean) => void>;
  debounceTimer: ReturnType<typeof setTimeout> | null;
  firstEnqueuedAt: number;
  activeAbort: AbortController | null;
  abortCount: number;
  generationEpoch: number;
};

export class TurnSupersededError extends Error {
  constructor() {
    super('Turn superseded by newer user message');
    this.name = 'TurnSupersededError';
  }
}

export function isAbortLikeError(err: unknown): boolean {
  if (err instanceof TurnSupersededError) return true;
  if (err instanceof Error) {
    if (err.name === 'AbortError' || err.name === 'CancelError') return true;
  }
  if (err != null && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (code === 'ERR_ABORTED' || code === 'ABORT_ERR') return true;
  }
  return false;
}

/**
 * 投稿直前に親ノートが削除されていないか確認する（P-02）。
 * 404 / NO_SUCH_NOTE の場合のみ false を返し、一時的なネットワーク障害では
 * 誤沈黙を避けるため true（継続）を返す。
 */
export async function verifyParentNoteExists(
  api: <T>(endpoint: string, param?: Record<string, unknown>) => Promise<T>,
  noteId: string,
  log?: (message: string) => void
): Promise<boolean> {
  try {
    await api('notes/show', { noteId });
    return true;
  } catch (err: unknown) {
    const status = getHttpStatus(err);
    const msg = err instanceof Error ? err.message : String(err);
    if (
      status === 404 ||
      status === 400 ||
      /NO_SUCH_NOTE|note not found/i.test(msg)
    ) {
      log?.(`親ノート(${noteId})が削除済みのため返信を中止します`);
      return false;
    }
    return true;
  }
}

/**
 * セッション単位の `IDLE -> COLLECTING -> GENERATING -> COMMITTING` ステートマシン。
 *
 * - `COLLECTING`: 短時間のデバウンス窓で同一ユーザーの連投を1ターンに合流する（生成状態と独立管理）。
 * - `GENERATING`: Read-only 区間中の割り込み到着時は `AbortController` で生成を中断し、
 *   未送信メッセージと合流して再合成する（連続中断は `maxAbortRetries` 回まで）。
 * - `COMMITTING`: 副作用のあるツール実行・投稿フェーズに入ったら中断不可にする。
 */
export class SessionTurnController {
  private readonly slots = new Map<string, SessionTurnSlot>();
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? (() => Date.now());
  }

  public getPhase(sessionKey: string): TurnPhase {
    const slot = this.slots.get(sessionKey);
    if (!slot) return 'IDLE';
    if (slot.generationPhase !== 'IDLE') return slot.generationPhase;
    return slot.collecting ? 'COLLECTING' : 'IDLE';
  }

  public isBusy(sessionKey: string): boolean {
    const slot = this.slots.get(sessionKey);
    if (!slot) return false;
    return (
      slot.generationPhase !== 'IDLE' ||
      slot.collecting ||
      slot.pendingMessages.length > 0 ||
      slot.pendingResolvers.length > 0
    );
  }

  /**
   * 進行中ターンのフェーズを `COMMITTING`（キャンセル不可）へ昇格する。
   * Write系Capability実行時またはMisskey投稿API呼び出し直前に呼ぶ。
   */
  public markCommitting(sessionKey: string): void {
    const slot = this.slots.get(sessionKey);
    if (slot && slot.generationPhase === 'GENERATING') {
      slot.generationPhase = 'COMMITTING';
    }
  }

  /**
   * 生成中 (`GENERATING`) に同一ユーザーから割り込みが到着した場合に
   * Read-only 区間の AbortController を発火させる。
   * 実際に中断できた場合のみ true を返す。
   */
  public tryAbortGenerating(sessionKey: string, maxAbortRetries = 2): boolean {
    const slot = this.slots.get(sessionKey);
    if (!slot || slot.generationPhase !== 'GENERATING' || !slot.activeAbort) {
      return false;
    }
    if (slot.abortCount >= maxAbortRetries) {
      return false;
    }
    slot.abortCount++;
    slot.activeAbort.abort(new TurnSupersededError());
    return true;
  }

  /**
   * デバウンス窓で連投を合流する。
   * 戻り値 `null` の場合は後続メッセージへ合流されたため呼び出し側はそのまま終了する。
   */
  public async collectOrCoalesce(
    sessionKey: string,
    msg: Message,
    cfg: CoalesceConfig
  ): Promise<MergedTurnBatch | null> {
    if (cfg.coalesceWindowMs <= 0) {
      return {
        latestMessage: msg,
        messages: [msg],
        wasSuperseded: false,
        wasCoalesced: false,
        mergedText: (msg.extractedText ?? msg.text ?? '').trim(),
      };
    }

    const slot = this.getOrCreateSlot(sessionKey);

    // 既に COLLECTING 中なら既存バッチへ合流する
    if (slot.collecting) {
      slot.pendingMessages.push(msg);
      const elapsed = this.now() - slot.firstEnqueuedAt;
      const remainingCap = Math.max(0, cfg.coalesceMaxWaitMs - elapsed);
      const nextDelay = Math.min(
        this.computeDynamicDelay(msg, cfg.coalesceWindowMs),
        remainingCap
      );
      if (slot.debounceTimer) {
        clearTimeout(slot.debounceTimer);
        slot.debounceTimer = null;
      }
      return await new Promise<MergedTurnBatch | null>((resolve) => {
        while (slot.pendingResolvers.length > 0) {
          const prevResolve = slot.pendingResolvers.shift();
          prevResolve?.(true);
        }
        slot.pendingResolvers.push((superseded) => {
          if (superseded) {
            resolve(null);
          } else {
            resolve(this.drainCollectedBatch(sessionKey));
          }
        });
        slot.debounceTimer = setTimeout(() => {
          const current = this.slots.get(sessionKey);
          if (!current) return;
          current.debounceTimer = null;
          const resolver = current.pendingResolvers.shift();
          resolver?.(false);
        }, nextDelay);
      });
    }

    // 新規 COLLECTING 開始（進行中の generationPhase とは独立して保持する）
    if (slot.debounceTimer) {
      clearTimeout(slot.debounceTimer);
      slot.debounceTimer = null;
    }
    slot.collecting = true;
    slot.pendingMessages = [msg];
    slot.firstEnqueuedAt = this.now();
    const delay = Math.min(
      this.computeDynamicDelay(msg, cfg.coalesceWindowMs),
      cfg.coalesceMaxWaitMs
    );

    return await new Promise<MergedTurnBatch | null>((resolve) => {
      slot.pendingResolvers.push((superseded) => {
        if (superseded) {
          resolve(null);
        } else {
          resolve(this.drainCollectedBatch(sessionKey));
        }
      });
      slot.debounceTimer = setTimeout(() => {
        const current = this.slots.get(sessionKey);
        if (!current) return;
        current.debounceTimer = null;
        const resolver = current.pendingResolvers.shift();
        resolver?.(false);
      }, delay);
    });
  }

  /**
   * `GENERATING` フェーズを実行し、AbortController をセッションに紐づける。
   */
  public async runAbortableGeneration<T>(
    sessionKey: string,
    task: (signal: AbortSignal, markCommitting: () => void) => Promise<T>
  ): Promise<{ status: 'completed'; value: T } | { status: 'aborted' }> {
    const slot = this.getOrCreateSlot(sessionKey);

    const controller = new AbortController();
    slot.generationPhase = 'GENERATING';
    slot.activeAbort = controller;
    slot.generationEpoch++;

    try {
      const value = await task(controller.signal, () => {
        this.markCommitting(sessionKey);
      });
      if (controller.signal.aborted) {
        return { status: 'aborted' };
      }
      slot.abortCount = 0;
      return { status: 'completed', value };
    } catch (err: unknown) {
      if (controller.signal.aborted || isAbortLikeError(err)) {
        return { status: 'aborted' };
      }
      throw err;
    } finally {
      if (slot.activeAbort === controller) {
        slot.activeAbort = null;
        slot.generationPhase = 'IDLE';
      }
      this.cleanupSlotIfIdle(sessionKey);
    }
  }

  private getOrCreateSlot(sessionKey: string): SessionTurnSlot {
    let slot = this.slots.get(sessionKey);
    if (!slot) {
      slot = {
        generationPhase: 'IDLE',
        collecting: false,
        pendingMessages: [],
        pendingResolvers: [],
        debounceTimer: null,
        firstEnqueuedAt: this.now(),
        activeAbort: null,
        abortCount: 0,
        generationEpoch: 0,
      };
      this.slots.set(sessionKey, slot);
    }
    return slot;
  }

  private cleanupSlotIfIdle(sessionKey: string): void {
    const slot = this.slots.get(sessionKey);
    if (!slot) return;
    if (
      slot.generationPhase === 'IDLE' &&
      !slot.collecting &&
      slot.debounceTimer == null &&
      slot.pendingMessages.length === 0 &&
      slot.pendingResolvers.length === 0 &&
      slot.abortCount === 0
    ) {
      this.slots.delete(sessionKey);
    }
  }

  private computeDynamicDelay(msg: Message, baseMs: number): number {
    const text = (msg.extractedText ?? msg.text ?? '').trim();
    // 短文かつ句点・疑問符がない場合は「続けて打っている最中」の可能性が高いため少し長めに待つ
    if (text.length > 0 && text.length <= 24 && !/[。！!？?]$/.test(text)) {
      return Math.round(baseMs * 1.4);
    }
    return baseMs;
  }

  private drainCollectedBatch(sessionKey: string): MergedTurnBatch | null {
    const slot = this.slots.get(sessionKey);
    if (!slot || slot.pendingMessages.length === 0) {
      if (slot) {
        slot.collecting = false;
        this.cleanupSlotIfIdle(sessionKey);
      }
      return null;
    }
    const messages = [...slot.pendingMessages];
    slot.pendingMessages = [];
    slot.collecting = false;
    this.cleanupSlotIfIdle(sessionKey);
    const latestMessage = messages[messages.length - 1];
    const mergedText = messages
      .map((m) => (m.extractedText ?? m.text ?? '').trim())
      .filter((t) => t.length > 0)
      .join('\n');
    return {
      latestMessage,
      messages,
      wasSuperseded: false,
      wasCoalesced: messages.length > 1,
      mergedText,
    };
  }
}
