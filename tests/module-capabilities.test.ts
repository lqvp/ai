import { describe, expect, it, vi } from 'vitest';
import { ModuleCapabilityRegistry } from '../src/capabilities/runtime.js';
import type {
  CapabilityExecutionContext,
  ModuleCapability,
} from '../src/capabilities/types.js';
import { validateCapabilityArguments } from '../src/capabilities/validate.js';
import type Message from '../src/message.js';
import {
  buildOpenaiTools,
  executeToolCall,
} from '../src/modules/aichat/tools.js';
import {
  isCanonicalDiceCommand,
  parseDiceSpec,
  rollDice,
} from '../src/modules/dice/index.js';
import {
  drawFortune,
  isCanonicalFortuneCommand,
} from '../src/modules/fortune/index.js';
import {
  createTimerSpec,
  isCanonicalTimerCommand,
  parseTimerText,
} from '../src/modules/timer/index.js';
import {
  parseCanonicalWeatherCommand,
  summarizeForecast,
} from '../src/modules/weather/index.js';

function capability(
  overrides: Partial<ModuleCapability> = {}
): ModuleCapability {
  return {
    name: 'test_capability',
    moduleName: 'test',
    description: 'test capability',
    parameters: {
      type: 'object',
      properties: {
        value: { type: 'integer', minimum: 1, maximum: 10 },
      },
      required: ['value'],
    },
    risk: 'read',
    execute: vi.fn(async () => ({
      status: 'ok' as const,
      summary: 'done',
      data: { ok: true },
    })),
    ...overrides,
  };
}

function executionContext(
  isMaster = false,
  isVerifiedMasterUserId = false
): CapabilityExecutionContext {
  return {
    ai: {} as never,
    msg: { userId: 'user1' } as Message,
    isMaster,
    isVerifiedMasterUserId,
    log: () => {},
  };
}

function call(
  name: string,
  args: Record<string, unknown>,
  id = 'call1'
): {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
} {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

describe('module capability validation', () => {
  it('validates required values, integer range, enums, and nested objects', () => {
    const issues = validateCapabilityArguments(
      {
        type: 'object',
        properties: {
          count: { type: 'integer', minimum: 1, maximum: 3 },
          day: { type: 'string', enum: ['今日', '明日'] },
          nested: {
            type: 'object',
            properties: {
              enabled: { type: 'boolean' },
            },
            required: ['enabled'],
          },
        },
        required: ['count'],
      },
      { count: 4, day: '明後日', nested: {} }
    );

    expect(issues.join('\n')).toContain('arguments.count は 3 以下');
    expect(issues.join('\n')).toContain('arguments.day');
    expect(issues.join('\n')).toContain('arguments.nested.enabled は必須');
  });
});

describe('ModuleCapabilityRuntime', () => {
  it('exposes capabilities as OpenAI tools and executes them', async () => {
    const registry = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [capability()] },
    ]);
    const runtime = registry.createRuntime(executionContext());

    const tools = runtime.getToolSpecs();
    expect(tools).toHaveLength(1);
    expect(tools[0].function.name).toBe('test_capability');

    const result = await runtime.execute(call('test_capability', { value: 2 }));
    const parsed = JSON.parse(result);
    expect(parsed.status).toBe('ok');
    expect(parsed.summary).toBe('done');
  });

  it('validates arguments before executing the capability', async () => {
    const cap = capability();
    const registry = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]);
    const runtime = registry.createRuntime(executionContext());

    const result = await runtime.execute(
      call('test_capability', { value: 99 })
    );
    expect(result).toContain('invalid test_capability arguments');
    expect(cap.execute).not.toHaveBeenCalled();
  });

  it('deduplicates semantically identical calls in one turn', async () => {
    const cap = capability();
    const registry = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]);
    const runtime = registry.createRuntime(executionContext());

    await runtime.execute(call('test_capability', { value: 2 }, 'a'));
    const duplicate = await runtime.execute(
      call('test_capability', { value: 2 }, 'b')
    );
    expect(duplicate).toContain('already executed');
    expect(cap.execute).toHaveBeenCalledTimes(1);
  });

  it('uses capability dedupe keys for semantically equivalent arguments', async () => {
    const cap = capability({
      getDedupeKey: () => ({ normalized: true }),
    });
    const runtime = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]).createRuntime(executionContext());

    await runtime.execute(call('test_capability', { value: 2 }, 'a'));
    const duplicate = await runtime.execute(
      call('test_capability', { value: 3 }, 'b')
    );
    expect(duplicate).toContain('already executed');
    expect(cap.execute).toHaveBeenCalledTimes(1);
  });

  it('collects result artifacts without duplicates', async () => {
    const cap = capability({
      execute: async () => ({
        status: 'ok',
        summary: 'done',
        artifacts: [{ id: 'file1', filename: 'out.png' }],
      }),
    });
    const runtime = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]).createRuntime(executionContext());

    await runtime.execute(call('test_capability', { value: 2 }));
    expect(runtime.getArtifacts()).toEqual([
      { id: 'file1', filename: 'out.png' },
    ]);
  });

  it('filters exposed capabilities by allowed risks', async () => {
    const cap = capability({ risk: 'private-write' });
    const registry = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]);
    const readOnlyRuntime = registry.createRuntime(executionContext(), {
      allowedRisks: ['read'],
    });

    expect(readOnlyRuntime.getToolSpecs()).toEqual([]);
    expect(
      await readOnlyRuntime.execute(call('test_capability', { value: 2 }))
    ).toContain('not available');
    expect(cap.execute).not.toHaveBeenCalled();
    expect(
      registry.createRuntime(executionContext()).getToolSpecs()
    ).toHaveLength(1);
  });

  it('hides master-only capabilities from non-master users', async () => {
    const cap = capability({ masterOnly: true });
    const registry = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]);

    expect(
      registry.createRuntime(executionContext(false)).getToolSpecs()
    ).toEqual([]);
    const denied = await registry
      .createRuntime(executionContext(false))
      .execute(call('test_capability', { value: 2 }));
    expect(denied).toContain('not available');
    expect(
      registry.createRuntime(executionContext(true)).getToolSpecs()
    ).toHaveLength(1);
  });

  it('hides strict master-user-id capabilities unless the configured ID matches', async () => {
    const cap = capability({
      masterOnly: true,
      requiresMasterUserId: true,
    });
    const registry = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]);

    expect(
      registry.createRuntime(executionContext(true)).getToolSpecs()
    ).toEqual([]);
    const denied = await registry
      .createRuntime(executionContext(true))
      .execute(call('test_capability', { value: 2 }));
    expect(denied).toContain('not available');
    expect(cap.execute).not.toHaveBeenCalled();
    expect(
      registry.createRuntime(executionContext(true, true)).getToolSpecs()
    ).toHaveLength(1);
  });

  it('enforces the per-turn action limit', async () => {
    const cap = capability();
    const runtime = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [cap] },
    ]).createRuntime(executionContext(), { maxActionsPerTurn: 1 });

    await runtime.execute(call('test_capability', { value: 2 }, 'a'));
    const result = await runtime.execute(
      call('test_capability', { value: 3 }, 'b')
    );
    expect(result).toContain('action limit');
    expect(cap.execute).toHaveBeenCalledTimes(1);
  });
});

describe('OpenAI tool integration', () => {
  it('adds module tools and routes execution', async () => {
    const runtime = new ModuleCapabilityRegistry([
      { getModuleCapabilities: () => [capability()] },
    ]).createRuntime(executionContext());
    const toolRuntime = buildOpenaiTools(undefined, null, {
      moduleRuntime: runtime,
    });

    expect(toolRuntime.tools.map((tool) => tool.function.name)).toEqual([
      'test_capability',
    ]);

    const result = await executeToolCall(
      call('test_capability', { value: 2 }),
      undefined,
      null,
      new Set(['test_capability']),
      undefined,
      runtime
    );
    expect(JSON.parse(result).status).toBe('ok');
  });
});

describe('pilot module helpers', () => {
  it('parses and rolls bounded dice specs', () => {
    expect(parseDiceSpec('2d6')).toEqual({ times: 2, sides: 6 });
    expect(parseDiceSpec('11d6')).toBeNull();
    expect(parseDiceSpec('2d1001')).toBeNull();
    const results = rollDice({ times: 3, sides: 6 });
    expect(results).toHaveLength(3);
    expect(results.every((value) => value >= 1 && value <= 6)).toBe(true);
  });

  it('draws the same fortune for the same user and day', () => {
    const first = drawFortune('user1', 'name');
    const second = drawFortune('user1', 'name');
    expect(second).toEqual(first);
    expect(first.text).toContain(first.omikuji);
    expect(first.text).toContain(first.luckyItem);
  });

  it('distinguishes canonical legacy commands from natural weather and timer phrasing', () => {
    expect(parseCanonicalWeatherCommand('天気')).not.toBeNull();
    expect(parseCanonicalWeatherCommand('天気 明日 高崎')).not.toBeNull();
    expect(parseCanonicalWeatherCommand('明日の高崎の天気を教えて')).toBeNull();
    expect(parseCanonicalWeatherCommand('天気を教えて')).toBeNull();

    expect(isCanonicalTimerCommand('10分')).toBe(true);
    expect(isCanonicalTimerCommand('1時間30分')).toBe(true);
    expect(isCanonicalTimerCommand('あと1分経ったら教えて')).toBe(false);
    expect(isCanonicalTimerCommand('1分後に教えて')).toBe(false);

    expect(isCanonicalDiceCommand('2d6')).toBe(true);
    expect(isCanonicalDiceCommand('2d6振って')).toBe(true);
    expect(isCanonicalDiceCommand('2d6 振って！')).toBe(true);
    expect(
      isCanonicalDiceCommand('2d6を振って、明日の高崎の天気も教えて')
    ).toBe(false);
    expect(isCanonicalFortuneCommand('おみくじ')).toBe(true);
    expect(isCanonicalFortuneCommand('占い！')).toBe(true);
    expect(isCanonicalFortuneCommand('おみくじを引いて、天気も教えて')).toBe(
      false
    );
  });

  it('normalizes timer text and rejects invalid durations', () => {
    expect(createTimerSpec({ minutes: 10 })).toMatchObject({
      ms: 600_000,
      label: '10分',
    });
    expect(createTimerSpec({ seconds: 0 })).toBeNull();
    expect(createTimerSpec({ hours: 25 })).toBeNull();
    expect(parseTimerText('1時間2分3秒')).toMatchObject({
      ms: 3_723_000,
      label: '1時間2分3秒',
    });
    expect(parseTimerText('0秒')).toBe('invalid');
  });

  it('summarizes forecast facts without final-message decoration', () => {
    const summary = summarizeForecast('高崎市', {
      date: '2026-12-04',
      dateLabel: '明日',
      weather: { emoji: '☀️', description: '快晴', serifKey: 'sunny' },
      tempMax: 12.4,
      tempMin: 3.6,
      rain: { T00_06: 0, T06_12: 10, T12_18: 20, T18_24: null },
    });
    expect(summary).toContain('高崎市の明日の天気は快晴');
    expect(summary).toContain('最高気温12℃');
    expect(summary).toContain('18-24時:-');
  });
});
