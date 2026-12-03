import { describe, expect, it } from 'vitest';
import type { MisskeyToolContext } from '../src/modules/aichat/misskey-tools.js';
import {
  buildOpenaiTools,
  executeToolCall,
  type WebIntegrationConfigs,
} from '../src/modules/aichat/tools.js';

const exa = (overrides: Record<string, unknown> = {}) =>
  ({ enabled: true, apiKey: 'exa-key', ...overrides }) as any;

const kagi = (overrides: Record<string, unknown> = {}) =>
  ({ enabled: true, apiKey: 'kagi-key', ...overrides }) as any;

const integrations = (
  overrides: Partial<WebIntegrationConfigs> = {}
): WebIntegrationConfigs => ({ ...overrides });

const misskeyCtx = (
  overrides: Partial<MisskeyToolContext> = {}
): MisskeyToolContext => ({
  api: async (endpoint: string, param?: Record<string, unknown>) => ({
    endpoint,
    param,
  }),
  allowReaction: true,
  ...overrides,
});

describe('buildOpenaiTools', () => {
  it('builds search and read tools when exa is enabled', () => {
    const runtime = buildOpenaiTools(integrations({ exa: exa() }));
    expect(runtime.tools.map((t) => t.function.name)).toEqual([
      'exa_search',
      'exa_read',
      'web_source_read',
    ]);
    expect(runtime.hasAnyTool).toBe(true);
    expect(runtime.maxRounds).toBe(6);
  });

  it('omits exa tools when the exa apiKey is missing', () => {
    const runtime = buildOpenaiTools(
      integrations({ exa: exa({ apiKey: undefined }) })
    );
    expect(runtime.tools).toEqual([]);
    expect(runtime.hasAnyTool).toBe(false);
  });

  it('omits exa_read when exa read is disabled', () => {
    const runtime = buildOpenaiTools(
      integrations({ exa: exa({ read: { enabled: false } }) })
    );
    expect(runtime.tools.map((t) => t.function.name)).toEqual([
      'exa_search',
      'web_source_read',
    ]);
  });

  it('returns no tools when exa is disabled', () => {
    const runtime = buildOpenaiTools(
      integrations({ exa: { enabled: false, apiKey: 'exa-key' } })
    );
    expect(runtime.tools).toEqual([]);
    expect(runtime.hasAnyTool).toBe(false);
  });

  it('builds kagi search and read tools by default when kagi is enabled', () => {
    const runtime = buildOpenaiTools(integrations({ kagi: kagi() }));
    expect(runtime.tools.map((t) => t.function.name)).toEqual([
      'kagi_search',
      'kagi_read',
      'web_source_read',
    ]);
  });

  it('builds opt-in kagi fastgpt and summarizer tools only when enabled', () => {
    const runtime = buildOpenaiTools(
      integrations({
        kagi: kagi({
          fastgpt: { enabled: true },
          summarizer: { enabled: true },
        }),
      })
    );
    expect(runtime.tools.map((t) => t.function.name)).toEqual([
      'kagi_search',
      'kagi_read',
      'web_source_read',
      'kagi_fastgpt',
      'kagi_summarize',
    ]);
  });

  it('omits kagi tools when disabled individually or missing an apiKey', () => {
    expect(
      buildOpenaiTools(integrations({ kagi: kagi({ apiKey: undefined }) }))
        .tools
    ).toEqual([]);
    expect(
      buildOpenaiTools(
        integrations({
          kagi: kagi({
            search: { enabled: false },
            read: { enabled: false },
          }),
        })
      ).tools
    ).toEqual([]);
  });

  it('keeps both exa and kagi tools available', () => {
    const runtime = buildOpenaiTools(
      integrations({ exa: exa(), kagi: kagi() })
    );
    expect(runtime.tools.map((t) => t.function.name)).toEqual([
      'exa_search',
      'exa_read',
      'kagi_search',
      'kagi_read',
      'web_source_read',
    ]);
  });

  it('caps the combined tool list at the OpenAI tool limit', () => {
    const specs = Array.from({ length: 130 }, (_, index) => ({
      type: 'function' as const,
      function: {
        name: `mcp__fake__tool${index}`,
        parameters: { type: 'object' as const, properties: {} },
      },
    }));
    const runtime = buildOpenaiTools(undefined, null, {
      mcpRuntime: {
        getToolSpecs: () => specs,
        hasTool: () => true,
        execute: async () => '{}',
        getToolCount: () => specs.length,
        getServerNames: () => ['fake'],
      },
    });

    expect(runtime.tools).toHaveLength(128);
    expect(runtime.tools[127].function.name).toBe('mcp__fake__tool127');
  });

  it('honors maxRounds from shared aichat tool options and clamps invalid values', () => {
    expect(
      buildOpenaiTools(integrations({ exa: exa() }), undefined, {
        maxRounds: 5,
      }).maxRounds
    ).toBe(5);
    expect(
      buildOpenaiTools(integrations({ exa: exa() }), undefined, {
        maxRounds: 0,
      }).maxRounds
    ).toBe(1);
    expect(
      buildOpenaiTools(integrations({ exa: exa() }), undefined, {
        maxRounds: Number.NaN,
      }).maxRounds
    ).toBe(6);
  });
});

describe('buildOpenaiTools with misskey tools', () => {
  it('appends misskey tools to exa tools', () => {
    const runtime = buildOpenaiTools(
      integrations({ exa: exa() }),
      misskeyCtx()
    );
    const names = runtime.tools.map((t) => t.function.name);
    expect(names).toContain('exa_search');
    expect(names).toContain('misskey_search_notes');
    expect(names).toContain('misskey_create_reaction');
    expect(runtime.hasAnyTool).toBe(true);
  });

  it('omits the reaction tool when disallowed', () => {
    const runtime = buildOpenaiTools(
      integrations({ exa: exa() }),
      misskeyCtx({ allowReaction: false })
    );
    const names = runtime.tools.map((t) => t.function.name);
    expect(names).toContain('misskey_search_notes');
    expect(names).not.toContain('misskey_create_reaction');
  });

  it('uses misskey tools alone when exa is disabled', () => {
    const runtime = buildOpenaiTools(undefined, misskeyCtx());
    expect(runtime.hasAnyTool).toBe(true);
    expect(runtime.tools.length).toBeGreaterThan(0);
  });

  it('returns no tools when misskey context is absent', () => {
    const runtime = buildOpenaiTools(undefined, null);
    expect(runtime.tools).toEqual([]);
    expect(runtime.hasAnyTool).toBe(false);
  });
});

describe('executeToolCall routing', () => {
  it('routes misskey tool calls to the misskey executor', async () => {
    const call = {
      id: 'call1',
      type: 'function' as const,
      function: {
        name: 'misskey_search_notes',
        arguments: '{"query":"hello"}',
      },
    };
    const result = await executeToolCall(call, undefined, misskeyCtx());
    const parsed = JSON.parse(result);
    expect(parsed.endpoint).toBe('notes/search');
  });

  it('validates kagi tool arguments before external API calls', async () => {
    const call = {
      id: 'kagi-call',
      type: 'function' as const,
      function: {
        name: 'kagi_search',
        arguments: '{"query":""}',
      },
    };
    const result = await executeToolCall(
      call,
      integrations({ kagi: kagi() }),
      misskeyCtx()
    );
    expect(result).toBe(
      'Error: kagi_search requires a non-empty "query" string.'
    );
  });

  it('returns a configuration error for opt-in kagi tools that are disabled', async () => {
    const call = {
      id: 'kagi-fastgpt-call',
      type: 'function' as const,
      function: {
        name: 'kagi_fastgpt',
        arguments: '{"query":"hello"}',
      },
    };
    const result = await executeToolCall(
      call,
      integrations({ kagi: kagi() }),
      misskeyCtx()
    );
    expect(result).toBe('Error: kagi fastgpt is disabled by configuration.');
  });

  it('routes the reaction tool even when disallowed', async () => {
    const call = {
      id: 'call2',
      type: 'function' as const,
      function: {
        name: 'misskey_create_reaction',
        arguments: '{"noteId":"n1","emoji":"👍"}',
      },
    };
    const result = await executeToolCall(
      call,
      undefined,
      misskeyCtx({ allowReaction: false })
    );
    expect(result).toBe('Error: reaction tool is disabled by configuration.');
  });

  it('returns unknown tool error for other names', async () => {
    const call = {
      id: 'call3',
      type: 'function' as const,
      function: { name: 'nonexistent_tool', arguments: '{}' },
    };
    const result = await executeToolCall(call, undefined, misskeyCtx());
    expect(result).toBe('Error: unknown tool "nonexistent_tool".');
  });
});
