import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '@/config/index.js';
import type Message from '@/message.js';
import type { Note } from '@/misskey/types.js';
import {
  AutonomousEventBus,
  createEventFollowUpStore,
  isSafeSurfaceNoteForFollowUp,
} from '@/modules/aichat/autonomous-bus.js';
import {
  computeSafeReplyVisibility,
  evaluateConversationHorizon,
  isUserClosingText,
  isUserRetractionText,
} from '@/modules/aichat/conversation-horizon.js';
import {
  AutonomySafetyController,
  canTriggerWriteActionFromProvenance,
  canWriteMemoryFromProvenance,
  lowestProvenance,
} from '@/modules/aichat/guardrails/provenance-gate.js';
import { formatMemoryPromptContext } from '@/modules/aichat/memory/memory-prompt.js';
import type { MemoryEntry } from '@/modules/aichat/memory/types.js';
import { PresenceSignaler } from '@/modules/aichat/presence-signaler.js';
import {
  SessionTurnController,
  verifyParentNoteExists,
} from '@/modules/aichat/turn-controller.js';
import { parseWanderDecision } from '@/modules/aichat/wander.js';
import KiatsuModule from '@/modules/kiatsu/index.js';
import { resolveTestConfig } from './test-config.js';

const tempDirs: string[] = [];

afterEach(async () => {
  vi.useRealTimers();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

function makeMockMessage(id: string, text: string): Message {
  return {
    id,
    text,
    extractedText: text,
    userId: 'user-1',
    isChat: false,
    visibility: 'public',
  } as unknown as Message;
}

function makeMockNote(overrides: Partial<Note> = {}): Note {
  return {
    id: 'note-1',
    createdAt: new Date().toISOString(),
    text: '今日はいい天気ですね',
    cw: null,
    userId: 'user-1',
    user: {
      id: 'user-1',
      name: 'Alice',
      username: 'alice',
      host: null,
      isBot: false,
    },
    visibility: 'public',
    replyId: null,
    renoteId: null,
    files: [],
    ...overrides,
  } as Note;
}

describe('P-05: Provenance Gate & AutonomySafetyController', () => {
  it('enforces strict provenance rules for memory writes and write actions', () => {
    expect(canWriteMemoryFromProvenance('T1_USER_DIRECT')).toBe(true);
    expect(canWriteMemoryFromProvenance('T0_SYSTEM')).toBe(false);
    expect(canWriteMemoryFromProvenance('T2_TL_AMBIENT')).toBe(false);
    expect(canWriteMemoryFromProvenance('T3_EXTERNAL_TOOL')).toBe(false);
    expect(canWriteMemoryFromProvenance('T4_SELF_GENERATED')).toBe(false);

    expect(canTriggerWriteActionFromProvenance('T0_SYSTEM')).toBe(true);
    expect(canTriggerWriteActionFromProvenance('T1_USER_DIRECT')).toBe(true);
    expect(canTriggerWriteActionFromProvenance('T2_TL_AMBIENT')).toBe(false);
    expect(canTriggerWriteActionFromProvenance('T3_EXTERNAL_TOOL')).toBe(false);
    expect(canTriggerWriteActionFromProvenance('T4_SELF_GENERATED')).toBe(
      false
    );

    expect(lowestProvenance(['T0_SYSTEM', 'T1_USER_DIRECT'])).toBe(
      'T1_USER_DIRECT'
    );
    expect(
      lowestProvenance(['T1_USER_DIRECT', 'T3_EXTERNAL_TOOL', 'T2_TL_AMBIENT'])
    ).toBe('T3_EXTERNAL_TOOL');
  });

  it('enforces kill switches, dry-run, budgets, and circuit breaker', () => {
    let nowMs = Date.parse('2026-06-01T10:00:00+09:00');
    const logs: string[] = [];
    const controller = new AutonomySafetyController({
      getConfig: () => ({
        dryRun: false,
        features: { wanderPoll: false },
        maxAutonomousActionsPerHour: 2,
        maxAutonomousActionsPerDay: 3,
        maxAutonomousPerUserPerDay: 2,
        circuitBreakerTripCount: 2,
        circuitBreakerCooldownMinutes: 30,
      }),
      log: (m) => logs.push(m),
      now: () => nowMs,
    });

    // Config-based kill switch
    expect(controller.checkAutonomousAction('wanderPoll')).toEqual({
      allowed: false,
      reason: 'kill_switch',
    });

    // Runtime kill switch override
    controller.setFeatureEnabled('wanderReply', false);
    expect(controller.checkAutonomousAction('wanderReply')).toEqual({
      allowed: false,
      reason: 'kill_switch',
    });
    controller.setFeatureEnabled('wanderReply', true);

    // Per-hour budget = 2
    expect(
      controller.checkAutonomousAction('wanderReply', {
        targetUserId: 'u1',
      })
    ).toEqual({ allowed: true, dryRun: false });
    expect(
      controller.checkAutonomousAction('wanderReply', {
        targetUserId: 'u1',
      })
    ).toEqual({ allowed: true, dryRun: false });
    expect(
      controller.checkAutonomousAction('wanderReply', {
        targetUserId: 'u2',
      })
    ).toEqual({ allowed: false, reason: 'hourly_budget' });

    // Advance 61 minutes: hourly budget resets, but u1 hit per-user daily limit (2)
    nowMs += 61 * 60_000;
    expect(
      controller.checkAutonomousAction('wanderReply', {
        targetUserId: 'u1',
      })
    ).toEqual({ allowed: false, reason: 'user_daily_budget' });
    // u2 is allowed (daily count becomes 3)
    expect(
      controller.checkAutonomousAction('wanderReply', {
        targetUserId: 'u2',
      })
    ).toEqual({ allowed: true, dryRun: false });
    // Daily budget = 3 now exhausted
    expect(controller.checkAutonomousAction('wanderPost')).toEqual({
      allowed: false,
      reason: 'daily_budget',
    });

    // Next day resets daily & per-user budgets
    nowMs += 24 * 60 * 60_000;
    expect(controller.checkAutonomousAction('wanderPost')).toEqual({
      allowed: true,
      dryRun: false,
    });

    // Circuit breaker opens after 2 guardrail trips within 10 minutes
    expect(controller.recordGuardrailTrip('taint_violation')).toBe(false);
    expect(controller.recordGuardrailTrip('taint_violation')).toBe(true);
    expect(controller.isCircuitOpen(nowMs)).toBe(true);
    expect(controller.checkAutonomousAction('wanderPost')).toEqual({
      allowed: false,
      reason: 'circuit_breaker_open',
    });

    // After 31 minutes cooldown, circuit closes
    nowMs += 31 * 60_000;
    expect(controller.isCircuitOpen(nowMs)).toBe(false);
    expect(logs.length).toBeGreaterThan(0);
  });

  it('does not consume budget in dry-run mode', () => {
    const controller = new AutonomySafetyController({
      getConfig: () => ({
        dryRun: true,
        maxAutonomousActionsPerHour: 1,
      }),
    });

    expect(controller.checkAutonomousAction('wanderPost')).toEqual({
      allowed: true,
      dryRun: true,
    });
    expect(controller.checkAutonomousAction('wanderPost')).toEqual({
      allowed: true,
      dryRun: true,
    });
  });
});

describe('P-04 & P-02: Conversation Horizon & Safe Visibility', () => {
  it('detects closing and retraction signals accurately', () => {
    expect(isUserClosingText('ありがとう！')).toBe(true);
    expect(isUserClosingText('おやすみ')).toBe(true);
    expect(isUserClosingText('👍✨')).toBe(true);
    expect(isUserClosingText('ありがとう！明日の天気は？')).toBe(false);

    expect(isUserRetractionText('あ、やっぱいいや')).toBe(true);
    expect(isUserRetractionText('自己解決しました！')).toBe(true);
    expect(isUserRetractionText('誤爆した')).toBe(true);
    expect(isUserRetractionText('おすすめのラーメン教えて')).toBe(false);
  });

  it('enforces monotonic visibility narrowing without widening', () => {
    expect(
      computeSafeReplyVisibility('public', { downgradePublicToHome: true })
    ).toBe('home');
    expect(
      computeSafeReplyVisibility('public', { downgradePublicToHome: false })
    ).toBe('public');
    expect(
      computeSafeReplyVisibility('home', { downgradePublicToHome: true })
    ).toBe('home');
    expect(
      computeSafeReplyVisibility('followers', { downgradePublicToHome: true })
    ).toBe('followers');
    expect(
      computeSafeReplyVisibility('specified', { downgradePublicToHome: true })
    ).toBe('specified');
  });

  it('evaluates multi-party step-back, retraction, closing, and visibility downgrade', () => {
    const now = Date.now();
    const retraction = evaluateConversationHorizon({
      history: [{ role: 'model', content: 'どうしましたか？', at: now - 1000 }],
      ownerUserId: 'u1',
      currentSpeakerUserId: 'u1',
      currentText: 'あ、やっぱいいや',
      isDirectMention: false,
      isChat: false,
      nowMs: now,
    });
    expect(retraction.posture).toBe('REACT_PREFERRED');
    expect(retraction.userRetractionSignal).toBe(true);
    expect(retraction.horizonNotice).toContain('[[REACT_ONLY]]');

    const multiParty = evaluateConversationHorizon({
      history: [
        { role: 'user', content: 'hi', speakerUserId: 'u1', at: now - 5000 },
        { role: 'model', content: 'hello', at: now - 4000 },
        {
          role: 'user',
          content: 'hey u1',
          speakerUserId: 'u2',
          at: now - 3000,
        },
        { role: 'user', content: 'yo u2', speakerUserId: 'u3', at: now - 2000 },
        { role: 'model', content: 'nice', at: now - 1500 },
        { role: 'model', content: 'sure', at: now - 1000 },
      ],
      ownerUserId: 'u1',
      currentSpeakerUserId: 'u2',
      currentText: 'それわかるわー',
      isDirectMention: false,
      isChat: false,
      nowMs: now,
    });
    expect(multiParty.posture).toBe('STEP_BACK');
    expect(multiParty.shouldDowngradeVisibility).toBe(true);
    expect(multiParty.horizonNotice).toContain('[[IGNORE]]');
  });
});

describe('P-01 & P-02: SessionTurnController & Parent Note Verification', () => {
  it('coalesces rapid messages within the debounce window', async () => {
    vi.useFakeTimers();
    const controller = new SessionTurnController({ now: () => Date.now() });
    const cfg = {
      coalesceWindowMs: 500,
      coalesceMaxWaitMs: 2000,
      maxAbortRetries: 2,
    };

    const p1 = controller.collectOrCoalesce(
      'sess-1',
      makeMockMessage('m1', 'あ、そういえば'),
      cfg
    );
    vi.advanceTimersByTime(200);
    const p2 = controller.collectOrCoalesce(
      'sess-1',
      makeMockMessage('m2', '明日の会議って何時だっけ？'),
      cfg
    );

    vi.advanceTimersByTime(600);
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBeNull();
    expect(r2).not.toBeNull();
    expect(r2?.wasCoalesced).toBe(true);
    expect(r2?.latestMessage.id).toBe('m2');
    expect(r2?.mergedText).toBe('あ、そういえば\n明日の会議って何時だっけ？');
  });

  it('aborts read-only generation, respects maxAbortRetries, and blocks abort once COMMITTING', async () => {
    const controller = new SessionTurnController();

    // 1. Read-only abort succeeds
    const gen1 = controller.runAbortableGeneration('sess-2', async (signal) => {
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
      });
      return 'never';
    });
    expect(controller.getPhase('sess-2')).toBe('GENERATING');
    expect(controller.tryAbortGenerating('sess-2', 1)).toBe(true);
    expect(await gen1).toEqual({ status: 'aborted' });

    // 2. Second abort on same session hits maxAbortRetries=1 and is rejected (no livelock)
    let resolveGen1b: (() => void) | undefined;
    const gen1b = controller.runAbortableGeneration('sess-2', async () => {
      await new Promise<void>((resolve) => {
        resolveGen1b = resolve;
      });
      return 'completed-after-cap';
    });
    expect(controller.tryAbortGenerating('sess-2', 1)).toBe(false);
    resolveGen1b?.();
    expect(await gen1b).toEqual({
      status: 'completed',
      value: 'completed-after-cap',
    });

    // 3. COMMITTING phase cannot be aborted
    let releaseCommit: (() => void) | undefined;
    const gen2 = controller.runAbortableGeneration(
      'sess-3',
      async (_signal, markCommitting) => {
        markCommitting();
        await new Promise<void>((resolve) => {
          releaseCommit = resolve;
        });
        return 'posted';
      }
    );
    expect(controller.getPhase('sess-3')).toBe('COMMITTING');
    expect(controller.tryAbortGenerating('sess-3', 2)).toBe(false);
    releaseCommit?.();
    expect(await gen2).toEqual({ status: 'completed', value: 'posted' });
  });

  it('does not clobber COLLECTING state when an aborted GENERATING turn exits', async () => {
    vi.useFakeTimers();
    const controller = new SessionTurnController({ now: () => Date.now() });
    const cfg = {
      coalesceWindowMs: 500,
      coalesceMaxWaitMs: 2000,
      maxAbortRetries: 2,
    };

    let finishAborted: (() => void) | undefined;
    const gen = controller.runAbortableGeneration('sess-race', async () => {
      await new Promise<void>((resolve) => {
        finishAborted = resolve;
      });
      return 'ignored';
    });

    expect(controller.tryAbortGenerating('sess-race', 2)).toBe(true);
    const p1 = controller.collectOrCoalesce(
      'sess-race',
      makeMockMessage('m1', 'まず1通目'),
      cfg
    );

    // Aborted turn finishes while m1 is still in COLLECTING
    finishAborted?.();
    expect(await gen).toEqual({ status: 'aborted' });
    expect(controller.getPhase('sess-race')).toBe('COLLECTING');

    vi.advanceTimersByTime(200);
    const p2 = controller.collectOrCoalesce(
      'sess-race',
      makeMockMessage('m2', '続けて2通目'),
      cfg
    );
    vi.advanceTimersByTime(800);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toBeNull();
    expect(r2?.wasCoalesced).toBe(true);
    expect(r2?.mergedText).toBe('まず1通目\n続けて2通目');
  });

  it('silently aborts on 404/NO_SUCH_NOTE but continues on transient 503', async () => {
    const okApi = vi.fn().mockResolvedValue({ id: 'n1' });
    expect(await verifyParentNoteExists(okApi, 'n1')).toBe(true);

    const notFoundApi = vi.fn().mockRejectedValue({
      response: { statusCode: 404 },
      message: 'NO_SUCH_NOTE',
    });
    expect(await verifyParentNoteExists(notFoundApi, 'n1')).toBe(false);

    const transientApi = vi.fn().mockRejectedValue({
      response: { statusCode: 503 },
      message: 'Service Unavailable',
    });
    expect(await verifyParentNoteExists(transientApi, 'n1')).toBe(true);
  });
});

describe('P-03: PresenceSignaler', () => {
  it('applies delayed thinking emoji, upgrades on search tool, and replaces cleanly', async () => {
    vi.useFakeTimers();
    const apiCalls: Array<{
      endpoint: string;
      param?: Record<string, unknown>;
    }> = [];
    const signaler = new PresenceSignaler({
      api: async <T>(endpoint: string, param?: Record<string, unknown>) => {
        apiCalls.push({ endpoint, param });
        return {} as T;
      },
      isEnabled: () => true,
      getConfig: () => ({
        enabled: true,
        delayMs: 1000,
        thinkingEmoji: '👀',
        searchingEmoji: '🔍',
      }),
    });

    signaler.startThinking('n1', false);
    await vi.advanceTimersByTimeAsync(1100);
    expect(apiCalls).toEqual([
      {
        endpoint: 'notes/reactions/create',
        param: { noteId: 'n1', reaction: '👀' },
      },
    ]);

    signaler.onToolCallStart('n1', false, 'kagi_search');
    await vi.advanceTimersByTimeAsync(10);
    expect(apiCalls).toEqual([
      {
        endpoint: 'notes/reactions/create',
        param: { noteId: 'n1', reaction: '👀' },
      },
      { endpoint: 'notes/reactions/delete', param: { noteId: 'n1' } },
      {
        endpoint: 'notes/reactions/create',
        param: { noteId: 'n1', reaction: '🔍' },
      },
    ]);

    const finalApplied: string[] = [];
    await signaler.replaceWithFinalReaction('n1', '❤️', async (emoji) => {
      finalApplied.push(emoji);
    });
    expect(apiCalls[apiCalls.length - 1]).toEqual({
      endpoint: 'notes/reactions/delete',
      param: { noteId: 'n1' },
    });
    expect(finalApplied).toEqual(['❤️']);
    expect(signaler.hasActivePresence('n1')).toBe(false);
  });
});

describe('P-07: AutonomousEventBus', () => {
  it('filters unsafe notes and enforces T1-only one-shot follow-up', async () => {
    expect(isSafeSurfaceNoteForFollowUp(makeMockNote())).toBe(true);
    expect(isSafeSurfaceNoteForFollowUp(makeMockNote({ cw: 'ネタバレ' }))).toBe(
      false
    );
    expect(
      isSafeSurfaceNoteForFollowUp(makeMockNote({ text: 'もう限界、しんどい' }))
    ).toBe(false);

    const dir = await mkdtemp(path.join(os.tmpdir(), 'ai-event-bus-'));
    tempDirs.push(dir);
    const nowMs = Date.parse('2026-06-02T12:00:00+09:00');
    const twoDaysAgo = nowMs - 48 * 60 * 60 * 1000;

    const entries: MemoryEntry[] = [
      {
        id: 'mem-t4',
        schemaVersion: 1,
        scope: 'user',
        userId: 'user-1',
        kind: 'event',
        memoryKey: 'event:bot-obs',
        content: 'bot観測由来のメモ',
        tags: [],
        confidence: 0.9,
        importance: 5,
        visibility: 'public',
        status: 'active',
        firstSeenAt: twoDaysAgo,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
        lastConfirmedAt: twoDaysAgo,
        source: { extraction: 'bot-action' },
      },
      {
        id: 'mem-private',
        schemaVersion: 1,
        scope: 'user',
        userId: 'user-1',
        kind: 'event',
        memoryKey: 'event:private',
        content: 'チャットで話した秘密の予定',
        tags: [],
        confidence: 0.9,
        importance: 5,
        visibility: 'private',
        status: 'active',
        firstSeenAt: twoDaysAgo,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
        lastConfirmedAt: twoDaysAgo,
        source: { extraction: 'conversation-extraction' },
      },
      {
        id: 'mem-t1-public',
        schemaVersion: 1,
        scope: 'user',
        userId: 'user-1',
        kind: 'event',
        memoryKey: 'event:exam',
        content: '明日資格試験を受ける予定',
        tags: [],
        confidence: 0.9,
        importance: 4,
        visibility: 'public',
        status: 'active',
        firstSeenAt: twoDaysAgo,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
        lastConfirmedAt: twoDaysAgo,
        source: { extraction: 'conversation-extraction' },
      },
    ];

    const safety = new AutonomySafetyController({
      getConfig: () => ({ dryRun: false }),
      now: () => nowMs,
    });
    const bus = new AutonomousEventBus({
      memoryStore: { getEntries: async () => entries },
      stateStore: createEventFollowUpStore(path.join(dir, 'events.json'), {
        now: () => nowMs,
      }),
      safety,
      getConfig: () => ({
        enabled: true,
        userCooldownHours: 72,
        maxPerDay: 3,
        minAgeHours: 12,
        maxAgeDays: 7,
      }),
      now: () => nowMs,
    });

    const matched = await bus.matchActiveUserEventFollowUp(makeMockNote());
    expect(matched?.memoryId).toBe('mem-t1-public');

    // Mark consumed -> never matches again (One-shot)
    await bus.markConsumed('mem-t1-public', 'user-1', 'followed_up');
    expect(await bus.matchActiveUserEventFollowUp(makeMockNote())).toBeNull();
  });
});

describe('P-06 & P-10: Kiatsu capability, Wander poll parser, and Memory age_hint', () => {
  it('exposes kiatsu_status as read-only capability and handles uninitialized execute safely', async () => {
    initConfig(
      resolveTestConfig({
        server: { host: 'https://example.com' },
        bot: { token: 'test-token' },
      })
    );
    const mod = new KiatsuModule();
    const caps = mod.getModuleCapabilities();
    expect(caps).toHaveLength(1);
    expect(caps[0]?.name).toBe('kiatsu_status');
    expect(caps[0]?.risk).toBe('read');

    const res = await caps[0]!.execute(
      {},
      {} as Parameters<NonNullable<(typeof caps)[0]>['execute']>[1]
    );
    expect(res.status).toBe('error');
  });

  it('parses valid wander poll, deduplicates choices, and drops invalid 1-choice poll', () => {
    const valid = parseWanderDecision(
      {
        reactions: [],
        reply: null,
        post: {
          text: '今日のおやつどっち派？',
          poll: { choices: ['チョコ', 'ポテチ', 'チョコ'], multiple: false },
        },
      },
      0
    );
    expect(valid.post?.poll).toEqual({
      choices: ['チョコ', 'ポテチ'],
      multiple: false,
    });

    const invalid = parseWanderDecision(
      {
        reactions: [],
        reply: null,
        post: {
          text: '独り言',
          poll: { choices: ['1つだけ'] },
        },
      },
      0
    );
    expect(invalid.post?.poll).toBeUndefined();
  });

  it('injects age_hint and soft confirmation guidance in memory prompt context', () => {
    const now = Date.now();
    const sixtyDaysAgo = now - 60 * 24 * 60 * 60 * 1000;
    const agingEntry: MemoryEntry = {
      id: 'm-aging',
      schemaVersion: 1,
      scope: 'user',
      userId: 'u1',
      kind: 'preference',
      memoryKey: 'pref:coffee',
      content: '深煎りコーヒーが好き',
      tags: [],
      confidence: 0.7,
      importance: 3,
      visibility: 'public',
      status: 'active',
      firstSeenAt: sixtyDaysAgo,
      createdAt: sixtyDaysAgo,
      updatedAt: sixtyDaysAgo,
      lastConfirmedAt: sixtyDaysAgo,
      source: { extraction: 'conversation-extraction' },
    };

    const text = formatMemoryPromptContext({
      profileSummary: null,
      userEntries: [agingEntry],
      observations: [],
    });
    expect(text).toContain('age_hint: aging');
    expect(text).toContain('断定せず');
  });
});
