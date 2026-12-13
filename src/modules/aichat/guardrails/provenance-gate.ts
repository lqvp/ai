import { todayKey } from '@/services/clock.js';
import { formatOperationalEvent } from '../operational-log.js';

/**
 * コンテキスト断片の出自レベル（Taint Policy）。
 * 記憶書き込みやWrite系ツールは T0/T1 由来のみ許可し、
 * TL観察・外部ツール出力・自投稿による自己強化学習ループを遮断する。
 */
export type ProvenanceTier =
  | 'T0_SYSTEM'
  | 'T1_USER_DIRECT'
  | 'T2_TL_AMBIENT'
  | 'T3_EXTERNAL_TOOL'
  | 'T4_SELF_GENERATED';

/** 機能別ランタイム Kill Switch で個別制御できる自律・会話機能 */
export type AutonomyFeature =
  | 'wanderReply'
  | 'wanderPost'
  | 'wanderReaction'
  | 'wanderPoll'
  | 'reactionFollowUp'
  | 'coalesceInterrupt'
  | 'presenceReaction'
  | 'eventFollowUp';

export type AutonomyKillSwitches = Partial<Record<AutonomyFeature, boolean>>;

export type AutonomyGuardrailConfig = {
  /** 全自律機能（wander / eventFollowUp / reactionFollowUp）の Dry-run モード */
  dryRun?: boolean;
  /** 機能別 Kill Switch（false 指定で該当機能のみ無停止停止） */
  features?: AutonomyKillSwitches;
  /** 1時間あたりの自律アクション総上限（既定: 12） */
  maxAutonomousActionsPerHour?: number;
  /** 1日あたりの自律アクション総上限（既定: 48） */
  maxAutonomousActionsPerDay?: number;
  /** 同一ユーザーへの1日あたり自律介入上限（既定: 4） */
  maxAutonomousPerUserPerDay?: number;
  /** 10分間にこの回数以上ガードレール遮断が続いたら自律機能を自動一時停止（既定: 5） */
  circuitBreakerTripCount?: number;
  /** 自動一時停止の継続時間（分、既定: 30） */
  circuitBreakerCooldownMinutes?: number;
};

export type AutonomyActionDecision =
  | { allowed: true; dryRun: boolean }
  | {
      allowed: false;
      reason:
        | 'kill_switch'
        | 'circuit_breaker_open'
        | 'hourly_budget'
        | 'daily_budget'
        | 'user_daily_budget';
    };

/** T1_USER_DIRECT のみ長期記憶・好感度書き込みを許可する。 */
export function canWriteMemoryFromProvenance(tier: ProvenanceTier): boolean {
  return tier === 'T1_USER_DIRECT';
}

/** Write系ツールの実行根拠として許容できる出自か判定する。 */
export function canTriggerWriteActionFromProvenance(
  tier: ProvenanceTier
): boolean {
  return tier === 'T0_SYSTEM' || tier === 'T1_USER_DIRECT';
}

/** 複数コンテキストが混在する場合、最も信頼度の低い出自レベルへ倒す。 */
export function lowestProvenance(
  tiers: readonly ProvenanceTier[]
): ProvenanceTier {
  const rank: Record<ProvenanceTier, number> = {
    T0_SYSTEM: 0,
    T1_USER_DIRECT: 1,
    T2_TL_AMBIENT: 2,
    T3_EXTERNAL_TOOL: 3,
    T4_SELF_GENERATED: 4,
  };
  let worst: ProvenanceTier = 'T0_SYSTEM';
  for (const tier of tiers) {
    if (rank[tier] > rank[worst]) {
      worst = tier;
    }
  }
  return worst;
}

const HOUR_MS = 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;

/**
 * 機能別 Kill Switch・Dry-run 観測・時間/日次/ユーザー別ハード予算・
 * 異常検知サーキットブレーカーをコード側で決定論的に強制する。
 *
 * 異常時は「全停止」ではなく直接メンション応答だけを維持し、
 * 自律系アクションのみを自動縮退（PAUSED）させる。
 */
export class AutonomySafetyController {
  private readonly now: () => number;
  private readonly log: (message: string) => void;
  private readonly getConfig: () => AutonomyGuardrailConfig | undefined;
  private readonly runtimeOverrides: AutonomyKillSwitches = {};

  private currentDay: string;
  private dailyCount = 0;
  private hourlyTimestamps: number[] = [];
  private userDailyCounts = new Map<string, number>();
  private recentGuardViolations: number[] = [];
  private circuitOpenUntil = 0;

  constructor(options: {
    getConfig: () => AutonomyGuardrailConfig | undefined;
    log?: (message: string) => void;
    now?: () => number;
  }) {
    this.getConfig = options.getConfig;
    this.log = options.log ?? (() => {});
    this.now = options.now ?? (() => Date.now());
    this.currentDay = todayKey(new Date(this.now()));
  }

  /** ランタイム上から個別機能を無停止でON/OFFする（Kill Switch）。 */
  public setFeatureEnabled(feature: AutonomyFeature, enabled: boolean): void {
    this.runtimeOverrides[feature] = enabled;
    this.log(
      formatOperationalEvent('autonomy_kill_switch_updated', {
        feature,
        enabled,
      })
    );
  }

  public isFeatureEnabled(feature: AutonomyFeature): boolean {
    if (this.runtimeOverrides[feature] !== undefined) {
      return this.runtimeOverrides[feature] === true;
    }
    const configured = this.getConfig()?.features?.[feature];
    return configured !== false;
  }

  public isDryRun(): boolean {
    return this.getConfig()?.dryRun === true;
  }

  public isCircuitOpen(nowMs = this.now()): boolean {
    return this.circuitOpenUntil > nowMs;
  }

  /**
   * ガードレール遮断イベント（Taint違反・自己連鎖・異常失敗）を記録し、
   * 10分間に閾値以上発生したら自律系を自動で一時停止する。
   */
  public recordGuardrailTrip(reason: string, detail?: string): boolean {
    const nowMs = this.now();
    this.recentGuardViolations = this.recentGuardViolations.filter(
      (ts) => nowMs - ts < TEN_MINUTES_MS
    );
    this.recentGuardViolations.push(nowMs);

    const cfg = this.getConfig();
    const tripCount = cfg?.circuitBreakerTripCount ?? 5;
    const cooldownMin = cfg?.circuitBreakerCooldownMinutes ?? 30;

    this.log(
      formatOperationalEvent('autonomy_guardrail_trip', {
        reason,
        detail,
        recentCount: this.recentGuardViolations.length,
        tripCount,
      })
    );

    if (this.recentGuardViolations.length >= tripCount) {
      this.circuitOpenUntil = nowMs + cooldownMin * 60_000;
      this.recentGuardViolations = [];
      this.log(
        formatOperationalEvent('autonomy_circuit_breaker_opened', {
          reason,
          cooldownMin,
          openUntil: this.circuitOpenUntil,
        })
      );
      return true;
    }
    return false;
  }

  /** 自律アクション1件を実行してよいか判定する（Dry-run時は予算消費せずログのみ）。 */
  public checkAutonomousAction(
    feature: AutonomyFeature,
    options: { targetUserId?: string; consumeBudget?: boolean } = {}
  ): AutonomyActionDecision {
    const nowMs = this.now();
    this.rolloverIfNeeded(nowMs);

    if (!this.isFeatureEnabled(feature)) {
      this.log(
        formatOperationalEvent('autonomy_action_blocked', {
          feature,
          reason: 'kill_switch',
        })
      );
      return { allowed: false, reason: 'kill_switch' };
    }

    if (this.isCircuitOpen(nowMs)) {
      this.log(
        formatOperationalEvent('autonomy_action_blocked', {
          feature,
          reason: 'circuit_breaker_open',
        })
      );
      return { allowed: false, reason: 'circuit_breaker_open' };
    }

    const cfg = this.getConfig();
    const maxPerHour = cfg?.maxAutonomousActionsPerHour ?? 12;
    const maxPerDay = cfg?.maxAutonomousActionsPerDay ?? 48;
    const maxPerUserPerDay = cfg?.maxAutonomousPerUserPerDay ?? 4;

    this.hourlyTimestamps = this.hourlyTimestamps.filter(
      (ts) => nowMs - ts < HOUR_MS
    );

    if (this.hourlyTimestamps.length >= maxPerHour) {
      this.log(
        formatOperationalEvent('autonomy_action_blocked', {
          feature,
          reason: 'hourly_budget',
          used: this.hourlyTimestamps.length,
          limit: maxPerHour,
        })
      );
      return { allowed: false, reason: 'hourly_budget' };
    }

    if (this.dailyCount >= maxPerDay) {
      this.log(
        formatOperationalEvent('autonomy_action_blocked', {
          feature,
          reason: 'daily_budget',
          used: this.dailyCount,
          limit: maxPerDay,
        })
      );
      return { allowed: false, reason: 'daily_budget' };
    }

    if (options.targetUserId) {
      const userCount = this.userDailyCounts.get(options.targetUserId) ?? 0;
      if (userCount >= maxPerUserPerDay) {
        this.log(
          formatOperationalEvent('autonomy_action_blocked', {
            feature,
            reason: 'user_daily_budget',
            targetUserId: options.targetUserId,
            used: userCount,
            limit: maxPerUserPerDay,
          })
        );
        return { allowed: false, reason: 'user_daily_budget' };
      }
    }

    const dryRun = this.isDryRun();
    if (!dryRun && options.consumeBudget !== false) {
      this.recordAutonomousAction(options.targetUserId, nowMs);
    }
    return { allowed: true, dryRun };
  }

  public recordAutonomousAction(
    targetUserId?: string,
    nowMs = this.now()
  ): void {
    this.rolloverIfNeeded(nowMs);
    this.hourlyTimestamps.push(nowMs);
    this.dailyCount++;
    if (targetUserId) {
      this.userDailyCounts.set(
        targetUserId,
        (this.userDailyCounts.get(targetUserId) ?? 0) + 1
      );
    }
  }

  public logDryRunAction(
    feature: AutonomyFeature,
    fields: Record<string, unknown> = {}
  ): void {
    this.log(
      formatOperationalEvent('autonomy_dry_run', {
        feature,
        ...fields,
      })
    );
  }

  private rolloverIfNeeded(nowMs: number): void {
    const day = todayKey(new Date(nowMs));
    if (day !== this.currentDay) {
      this.currentDay = day;
      this.dailyCount = 0;
      this.userDailyCounts.clear();
    }
  }
}
