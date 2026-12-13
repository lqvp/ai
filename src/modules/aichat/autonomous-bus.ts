import type { Note } from '@/misskey/types.js';
import { todayKey } from '@/services/clock.js';
import {
  type AutonomySafetyController,
  canWriteMemoryFromProvenance,
  type ProvenanceTier,
} from './guardrails/provenance-gate.js';
import { JsonFileStore, stripDangerousKeys } from './json-file-store.js';
import type { AichatMemoryStore } from './memory/memory-store.js';
import type { MemoryEntry } from './memory/types.js';
import { formatOperationalEvent } from './operational-log.js';

export type EventFollowUpState = {
  version: 1;
  /** 1回限り（One-shot）で消化済みの memory_id -> consumedAt(ms) */
  consumedMemoryIds: Record<string, number>;
  /** 同一ユーザーへの最終フォロー時刻（userId -> ms） */
  userLastFollowUpAt: Record<string, number>;
  /** 日次フォロー件数 */
  day: string;
  dailyCount: number;
};

export type EventFollowUpConfig = {
  enabled?: boolean;
  /** 同一ユーザーへのフォロー間隔（時間、既定: 72） */
  userCooldownHours?: number;
  /** 1日あたりの最大イベントフォロー件数（既定: 3） */
  maxPerDay?: number;
  /** 記憶作成からの最小経過時間（時間、既定: 12） */
  minAgeHours?: number;
  /** 記憶作成からの最大経過時間（日、既定: 7） */
  maxAgeDays?: number;
};

export type MatchedEventFollowUp = {
  memoryId: string;
  userId: string;
  summary: string;
  lastConfirmedAt: number;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** 愚痴・深刻な不調・荒れ気味の浮上投稿ではイベントフォローを差し控える */
const SENSITIVE_OR_VENT_PATTERN =
  /(?:死にたい|消えたい|限界|つらい|辛い|しんどい|最悪|ムカつく|許せない|泣いた|病院|救急|訃報|葬式|事故|炎上)/;

function normalizeEventFollowUpState(raw: unknown): EventFollowUpState {
  const safe = stripDangerousKeys(raw);
  const obj =
    safe != null && typeof safe === 'object'
      ? (safe as Record<string, unknown>)
      : {};
  const consumed: Record<string, number> = {};
  if (
    obj.consumedMemoryIds != null &&
    typeof obj.consumedMemoryIds === 'object'
  ) {
    for (const [k, v] of Object.entries(
      obj.consumedMemoryIds as Record<string, unknown>
    )) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        consumed[k] = v;
      }
    }
  }
  const userLast: Record<string, number> = {};
  if (
    obj.userLastFollowUpAt != null &&
    typeof obj.userLastFollowUpAt === 'object'
  ) {
    for (const [k, v] of Object.entries(
      obj.userLastFollowUpAt as Record<string, unknown>
    )) {
      if (typeof v === 'number' && Number.isFinite(v) && v > 0) {
        userLast[k] = v;
      }
    }
  }
  return {
    version: 1,
    consumedMemoryIds: consumed,
    userLastFollowUpAt: userLast,
    day: typeof obj.day === 'string' ? obj.day : todayKey(),
    dailyCount:
      typeof obj.dailyCount === 'number' && Number.isFinite(obj.dailyCount)
        ? Math.max(0, Math.trunc(obj.dailyCount))
        : 0,
  };
}

export function createEventFollowUpStore(
  filePath: string,
  options: { log?: (message: string) => void; now?: () => number } = {}
): JsonFileStore<EventFollowUpState> {
  return new JsonFileStore<EventFollowUpState>({
    filePath,
    createDefault: () => ({
      version: 1,
      consumedMemoryIds: {},
      userLastFollowUpAt: {},
      day: todayKey(),
      dailyCount: 0,
    }),
    normalize: normalizeEventFollowUpState,
    log: options.log,
    now: options.now,
  });
}

/** 記憶の出自が「直接会話（T1）」由来か検証する。 */
function isDirectConversationEventMemory(entry: MemoryEntry): boolean {
  if (entry.status !== 'active') return false;
  if (entry.scope !== 'user' || entry.kind !== 'event') return false;
  // migration や bot 観測由来の記憶は能動フォローに使わない
  const provenance: ProvenanceTier =
    entry.source.extraction === 'conversation-extraction'
      ? 'T1_USER_DIRECT'
      : entry.source.extraction === 'bot-action'
        ? 'T4_SELF_GENERATED'
        : 'T2_TL_AMBIENT';
  return canWriteMemoryFromProvenance(provenance);
}

/** 浮上ノートがフォローしてよい穏やかな公開投稿か判定する。 */
export function isSafeSurfaceNoteForFollowUp(note: Note): boolean {
  if (note.cw != null && note.cw.trim() !== '') return false;
  if (note.replyId != null || note.renoteId != null) return false;
  if (note.visibility === 'followers' || note.visibility === 'specified') {
    return false;
  }
  if ((note.files ?? []).some((f) => f.isSensitive === true)) return false;
  const text = (note.text ?? '').trim();
  if (!text) return false;
  if (SENSITIVE_OR_VENT_PATTERN.test(text)) return false;
  return true;
}

/**
 * 予算制御付き自律イベントバス（P-07）。
 *
 * 機械的なDMやタイマー通知を行わず、「本人が直接藍に話した予定・出来事記憶」について、
 * 対象ユーザーが実際にTLへ穏やかな投稿で浮上した瞬間にだけ、1回限り（One-shot）の
 * 気遣いヒントを `wander` 候補へ提供する。
 */
export class AutonomousEventBus {
  private readonly now: () => number;
  private readonly log: (message: string) => void;

  constructor(
    private readonly deps: {
      memoryStore: Pick<AichatMemoryStore, 'getEntries'>;
      stateStore: JsonFileStore<EventFollowUpState>;
      safety: AutonomySafetyController;
      getConfig: () => EventFollowUpConfig | undefined;
      log?: (message: string) => void;
      now?: () => number;
    }
  ) {
    this.now = deps.now ?? (() => Date.now());
    this.log = deps.log ?? (() => {});
  }

  /**
   * TL巡回中に見かけたユーザー投稿に対し、1回限りのイベント記憶フォロー候補があれば返す。
   * 条件を満たさない場合は null を返す。
   */
  public async matchActiveUserEventFollowUp(
    note: Note
  ): Promise<MatchedEventFollowUp | null> {
    const cfg = this.deps.getConfig();
    if (cfg?.enabled !== true) return null;
    if (!isSafeSurfaceNoteForFollowUp(note)) return null;

    const userId = note.user?.id;
    if (!userId) return null;

    const decision = this.deps.safety.checkAutonomousAction('eventFollowUp', {
      targetUserId: userId,
      consumeBudget: false,
    });
    if (!decision.allowed) return null;

    const nowMs = this.now();
    const state = await this.deps.stateStore.load();
    const today = todayKey(new Date(nowMs));
    const maxPerDay = cfg.maxPerDay ?? 3;
    if (state.day === today && state.dailyCount >= maxPerDay) {
      return null;
    }

    const cooldownMs = (cfg.userCooldownHours ?? 72) * HOUR_MS;
    const lastAt = state.userLastFollowUpAt[userId] ?? 0;
    if (nowMs - lastAt < cooldownMs) {
      return null;
    }

    const minAgeMs = (cfg.minAgeHours ?? 12) * HOUR_MS;
    const maxAgeMs = (cfg.maxAgeDays ?? 7) * DAY_MS;

    const memories = await this.deps.memoryStore.getEntries();

    const eligible = memories
      .filter((entry) => {
        if (entry.userId !== userId) return false;
        if (entry.visibility !== 'public') return false;
        if (!isDirectConversationEventMemory(entry)) return false;
        if (state.consumedMemoryIds[entry.id] != null) return false;
        const ageMs = nowMs - entry.lastConfirmedAt;
        if (ageMs < minAgeMs || ageMs > maxAgeMs) return false;
        if (entry.expiresAt != null && entry.expiresAt <= nowMs) return false;
        return true;
      })
      .sort(
        (a, b) =>
          b.importance - a.importance || b.lastConfirmedAt - a.lastConfirmedAt
      );

    const best = eligible[0];
    if (!best) return null;

    if (decision.dryRun) {
      this.deps.safety.logDryRunAction('eventFollowUp', {
        userId,
        memoryId: best.id,
        noteId: note.id,
      });
      return null;
    }

    return {
      memoryId: best.id,
      userId,
      summary: best.content,
      lastConfirmedAt: best.lastConfirmedAt,
    };
  }

  /**
   * フォローを実行（または無反応により消化）した記憶を即座に consumed 化し、
   * 二度と同じ記憶を掘り返さないことを保証する。
   */
  public async markConsumed(
    memoryId: string,
    userId: string,
    outcome: 'followed_up' | 'ignored_by_user',
    options: { recordBudget?: boolean } = {}
  ): Promise<void> {
    const nowMs = this.now();
    const today = todayKey(new Date(nowMs));

    await this.deps.stateStore.update((state) => {
      const dailyCount = state.day === today ? state.dailyCount : 0;
      const next: EventFollowUpState = {
        ...state,
        day: today,
        dailyCount: outcome === 'followed_up' ? dailyCount + 1 : dailyCount,
        consumedMemoryIds: {
          ...state.consumedMemoryIds,
          [memoryId]: nowMs,
        },
        userLastFollowUpAt:
          outcome === 'followed_up'
            ? { ...state.userLastFollowUpAt, [userId]: nowMs }
            : state.userLastFollowUpAt,
      };
      return { next, result: undefined };
    });

    if (outcome === 'followed_up' && options.recordBudget !== false) {
      this.deps.safety.recordAutonomousAction(userId, nowMs);
    }

    this.log(
      formatOperationalEvent('event_follow_up_consumed', {
        memoryId,
        userId,
        outcome,
      })
    );
  }
}
