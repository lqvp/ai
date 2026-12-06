import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ConfigError,
  initConfig,
  loadConfig,
  resolveConfig,
} from '../src/config/index.js';
import { formatPressureSettings } from '../src/modules/info/format.js';

const base = {
  server: {
    host: 'https://example.com/',
  },
  bot: {
    token: 'token',
  },
};

function withServer(server: Record<string, unknown>) {
  return {
    ...base,
    server: {
      ...base.server,
      ...server,
    },
  };
}

describe('loadConfig value references', () => {
  it('resolves env references recursively after schema resolution', () => {
    process.env.AI_TEST_LLM_KEY = 'test-secret';
    const config = resolveConfig({
      ...base,
      llm: {
        openai: {
          apiKey: '${env:AI_TEST_LLM_KEY}',
          baseUrl: 'https://llm.example.com/v1',
          model: 'test-model',
        },
      },
    });
    expect(config.llm?.openai?.apiKey).toBe('test-secret');
    delete process.env.AI_TEST_LLM_KEY;
  });

  it('rejects unresolved env references instead of falling back to the default OpenAI endpoint', () => {
    delete process.env.AI_TEST_MISSING_LLM_BASE_URL;
    expect(() =>
      resolveConfig({
        ...base,
        llm: {
          openai: {
            apiKey: 'test-secret',
            baseUrl: '${env:AI_TEST_MISSING_LLM_BASE_URL}',
          },
        },
      })
    ).toThrow(/AI_TEST_MISSING_LLM_BASE_URL/);
  });
});

describe('resolveConfig', () => {
  it('normalizes host and derives urls', () => {
    const config = resolveConfig(base);
    expect(config.server.host).toBe('https://example.com');
    expect(config.server.apiUrl).toBe('https://example.com/api');
    expect(config.server.wsUrl).toBe('wss://example.com');
  });

  it('derives ws:// for http hosts', () => {
    const config = resolveConfig(withServer({ host: 'http://localhost:3000' }));
    expect(config.server.wsUrl).toBe('ws://localhost:3000');
  });

  it('keeps aichat.tools.maxRounds even without web tool integrations', () => {
    const config = resolveConfig({
      ...base,
      aichat: { tools: { maxRounds: 9 } },
    });
    expect(config.aichat.tools?.maxRounds).toBe(9);
  });

  it('keeps llm.budget even when the aichat section is omitted', () => {
    const config = resolveConfig({
      ...base,
      llm: { budget: { maxCallsPerDay: 123 } },
    });
    expect(config.llm.budget?.maxCallsPerDay).toBe(123);
  });

  it('accepts and validates aichat orchestrator settings', () => {
    const config = resolveConfig({
      ...base,
      aichat: {
        orchestrator: { enabled: true, mode: 'hybrid', maxActionsPerTurn: 2 },
      },
    });
    expect(config.aichat.orchestrator?.mode).toBe('hybrid');
    expect(() =>
      resolveConfig({
        ...base,
        aichat: { orchestrator: { mode: 'router' as never } },
      })
    ).toThrow(/aichat\.orchestrator\.mode/);
    expect(() =>
      resolveConfig({
        ...base,
        aichat: { orchestrator: { maxActionsPerTurn: 6 } },
      })
    ).toThrow(/aichat\.orchestrator\.maxActionsPerTurn/);
  });

  it('rejects missing host/token', () => {
    expect(() => resolveConfig({})).toThrow(ConfigError);
    expect(() =>
      resolveConfig({ server: { host: 'https://example.com' } })
    ).toThrow(ConfigError);
  });

  it('rejects invalid host and probability', () => {
    expect(() => resolveConfig(withServer({ host: 'example.com' }))).toThrow(
      ConfigError
    );
    expect(() =>
      resolveConfig({
        ...base,
        aichat: { autoNote: { probability: 1.5 } },
      })
    ).toThrow(ConfigError);
  });

  it('rejects autoNote intervals that overflow Node timers after jitter', () => {
    expect(() =>
      resolveConfig({
        ...base,
        aichat: { autoNote: { intervalMinutes: 35773 } },
      })
    ).not.toThrow();
    expect(() =>
      resolveConfig({
        ...base,
        aichat: { autoNote: { intervalMinutes: 35774 } },
      })
    ).toThrow(/aichat\.autoNote\.intervalMinutes/);
  });

  it('rejects non-table TOML values in object sections', () => {
    expect(() =>
      resolveConfig({
        ...base,
        features: new Date('2026-01-01') as never,
      })
    ).toThrow(/features はテーブル/);
  });

  it('rejects dangerous inherited-key names as unknown config keys', () => {
    const protoKeyed = JSON.parse('{"__proto__":{"poll":false}}');
    expect(() => resolveConfig({ ...base, features: protoKeyed })).toThrow(
      /features\.__proto__/
    );
    const constructorKeyed = JSON.parse('{"constructor":{}}');
    expect(() =>
      resolveConfig({ ...base, features: constructorKeyed })
    ).toThrow(/features\.constructor/);
  });

  it('validates user agents with Node-compatible header characters', () => {
    expect(() =>
      resolveConfig({
        ...base,
        bot: {
          ...base.bot,
          userAgent: { http: 'AiBot/3.7 (Montréal)' },
        },
      })
    ).not.toThrow();
    expect(() =>
      resolveConfig({
        ...base,
        bot: {
          ...base.bot,
          userAgent: { http: '藍 Bot' },
        },
      })
    ).toThrow(/bot\.userAgent\.http/);
  });

  it('rejects non-scalar defaultVisibility values', () => {
    expect(() =>
      resolveConfig({
        ...base,
        posting: { defaultVisibility: ['home'] as never },
      })
    ).toThrow(/posting\.defaultVisibility/);
  });

  it('rejects non-string update checker repositories', () => {
    expect(() =>
      resolveConfig({
        ...base,
        updateChecker: { repository: ['lqvp/ai'] as never },
      })
    ).toThrow(ConfigError);
  });

  it('rejects out-of-range maxResults with the setting path', () => {
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { exa: { search: { maxResults: 99 } } },
      })
    ).toThrow(/integrations\.exa\.search\.maxResults/);
  });

  it('accepts in-range integration settings and rejects unknown sections', () => {
    const config = resolveConfig({
      ...base,
      integrations: {
        exa: {
          search: { maxResults: 1 },
          read: { maxCharacters: 100 },
        },
        kagi: {
          enabled: true,
          apiKey: 'kagi-key',
          search: {
            maxResults: 10,
            workflow: 'news',
            lensId: 'lens-1',
            region: 'jp',
            safeSearch: true,
            timeoutSeconds: 4,
            extractCount: 2,
            extractTimeoutSeconds: 4,
            extractMaxCharacters: 5000,
          },
          read: {
            maxCharacters: 1000,
            maxTotalCharacters: 8000,
            timeoutSeconds: 10,
          },
          fastgpt: { enabled: false, cache: true, maxCharacters: 8000 },
          summarizer: {
            enabled: false,
            engine: 'cecil',
            summaryType: 'takeaway',
            targetLanguage: 'JA',
            maxCharacters: 8000,
          },
        },
      },
    });
    expect(config.integrations.exa?.search?.maxResults).toBe(1);
    expect(config.integrations.exa?.read?.maxCharacters).toBe(100);
    expect(config.integrations.kagi?.search?.workflow).toBe('news');
    expect(config.integrations.kagi?.search?.extractCount).toBe(2);
    expect(config.integrations.kagi?.search?.extractTimeoutSeconds).toBe(4);
    expect(config.integrations.kagi?.search?.extractMaxCharacters).toBe(5000);
    expect(config.integrations.kagi?.read?.maxTotalCharacters).toBe(8000);
    expect(config.integrations.kagi?.read?.timeoutSeconds).toBe(10);
    expect(config.integrations.kagi?.summarizer?.targetLanguage).toBe('JA');
    expect(() =>
      resolveConfig({ ...base, jenkins: { something: true } } as never)
    ).toThrow(/不明な設定キー/);
  });

  it('accepts MCP server settings and preserves them', () => {
    const config = resolveConfig({
      ...base,
      aichat: {
        tools: {
          mcpServers: {
            localdocs: {
              command: 'npx',
              args: ['-y', 'example-mcp-server'],
              env: { API_KEY: '${env:MCP_API_KEY}' },
              cwd: '/tmp',
              timeoutMs: 5000,
              allowTools: ['search*'],
              denyTools: ['searchAdmin'],
              allowNonMaster: true,
              allowInThirdPartyContext: true,
              maxCallsPerTurn: 3,
              maxTools: 20,
            },
            remote: {
              url: 'https://mcp.example.com/mcp',
              transport: 'streamable-http',
              headers: { Authorization: 'Bearer ${env:MCP_TOKEN}' },
            },
          },
        },
      },
    });

    const servers = config.aichat.tools?.mcpServers;
    expect(servers?.localdocs.command).toBe('npx');
    expect(servers?.localdocs.allowTools).toEqual(['search*']);
    expect(servers?.remote.transport).toBe('streamable-http');
    expect(servers?.remote.headers?.Authorization).toBe(
      'Bearer ${env:MCP_TOKEN}'
    );
  });

  it('rejects invalid MCP server settings with setting paths', () => {
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {},
            },
          },
        },
      })
    ).toThrow(/command または url/);
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {
                command: 'npx',
                url: 'https://mcp.example.com/mcp',
              },
            },
          },
        },
      })
    ).toThrow(/command または url/);
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {
                url: 'file:///tmp/mcp',
              },
            },
          },
        },
      })
    ).toThrow(/mcpServers\.invalid\.url/);
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {
                url: 'http://mcp.example.com/mcp',
              },
            },
          },
        },
      })
    ).toThrow(/平文 http:\/\/ は loopback/);
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {
                url: 'http://127.example.com/mcp',
              },
            },
          },
        },
      })
    ).toThrow(/平文 http:\/\/ は loopback/);
    expect(
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              local: {
                url: 'http://127.0.0.1:3000/mcp',
              },
            },
          },
        },
      }).aichat.tools?.mcpServers?.local.url
    ).toBe('http://127.0.0.1:3000/mcp');
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {
                command: 'npx',
                ...({ unknownKey: true } as Record<string, unknown>),
              },
            },
          },
        },
      })
    ).toThrow(/mcpServers\.invalid\.unknownKey/);
    expect(() =>
      resolveConfig({
        ...base,
        aichat: {
          tools: {
            mcpServers: {
              invalid: {
                command: 'npx',
                maxCallsPerTurn: 21,
              },
            },
          },
        },
      })
    ).toThrow(/mcpServers\.invalid\.maxCallsPerTurn/);
  });

  it('rejects invalid kagi ranges and enum values with setting paths', () => {
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { kagi: { search: { maxResults: 11 } } },
      })
    ).toThrow(/integrations\.kagi\.search\.maxResults/);
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { kagi: { search: { workflow: 'forums' as never } } },
      })
    ).toThrow(/integrations\.kagi\.search\.workflow/);
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { kagi: { search: { extractCount: 11 } } },
      })
    ).toThrow(/integrations\.kagi\.search\.extractCount/);
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { kagi: { search: { timeoutSeconds: 4.5 } } },
      })
    ).toThrow(/integrations\.kagi\.search\.timeoutSeconds/);
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { kagi: { read: { timeoutSeconds: 0.4 } } },
      })
    ).toThrow(/integrations\.kagi\.read\.timeoutSeconds/);
    expect(() =>
      resolveConfig({
        ...base,
        integrations: { kagi: { summarizer: { engine: 'invalid' as never } } },
      })
    ).toThrow(/integrations\.kagi\.summarizer\.engine/);
    expect(() =>
      resolveConfig({
        ...base,
        integrations: {
          kagi: { summarizer: { summaryType: 'bullets' as never } },
        },
      })
    ).toThrow(/integrations\.kagi\.summarizer\.summaryType/);
  });

  it('strips trailing slashes from wsUrl', () => {
    const config = resolveConfig(
      withServer({ host: 'https://example.com///' })
    );
    expect(config.server.wsUrl).toBe('wss://example.com');
  });

  it('validates aichat, masterUserId and openai.jsonMode', () => {
    const config = resolveConfig({
      ...base,
      bot: { ...base.bot, masterUserId: 'uid-1' },
      llm: { openai: { jsonMode: 'none' } },
      aichat: {
        enabled: true,
        affinity: { ignoreThreshold: -40 },
        wander: {
          enabled: true,
          timelines: ['home', 'hybrid'],
          activeHours: { start: 9, end: 23 },
          minRunsPerHour: 2,
          maxRunsPerHour: 4,
          replyProbability: 0.35,
          postProbability: 0.25,
        },
        reactionFollowUp: {
          enabled: true,
          minAffinity: 30,
          probability: 0.25,
          delaySeconds: 10,
        },
      },
    });
    expect(config.bot.masterUserId).toBe('uid-1');
    expect(config.aichat?.affinity?.ignoreThreshold).toBe(-40);
    expect(config.aichat?.wander?.timelines).toEqual(['home', 'hybrid']);
    expect(config.aichat?.wander?.minRunsPerHour).toBe(2);
    expect(config.aichat?.wander?.maxRunsPerHour).toBe(4);

    // 境界値（0, 12）や片側のみ指定・同値も許可される
    for (const wander of [
      { minRunsPerHour: 0, maxRunsPerHour: 12 },
      { minRunsPerHour: 3, maxRunsPerHour: 3 },
      { minRunsPerHour: 2 },
      { maxRunsPerHour: 5 },
    ]) {
      expect(() =>
        resolveConfig({ ...base, aichat: { wander } })
      ).not.toThrow();
    }

    for (const invalidWander of [
      { minRunsPerHour: -1 },
      { maxRunsPerHour: -1 },
      { minRunsPerHour: 13 },
      { maxRunsPerHour: 13 },
      { minRunsPerHour: 1.5 },
      { maxRunsPerHour: 2.5 },
      { minRunsPerHour: 4, maxRunsPerHour: 2 },
    ]) {
      expect(() =>
        resolveConfig({ ...base, aichat: { wander: invalidWander } })
      ).toThrow(ConfigError);
    }

    expect(() =>
      resolveConfig({
        ...base,
        llm: { openai: { jsonMode: 'invalid' as never } },
      })
    ).toThrow(ConfigError);

    expect(() =>
      resolveConfig({
        ...base,
        aichat: { affinity: { ignoreThreshold: 10 } },
      })
    ).toThrow(ConfigError);

    expect(() =>
      resolveConfig({
        ...base,
        aichat: { wander: { timelines: ['invalid' as never] } },
      })
    ).toThrow(ConfigError);

    expect(() =>
      resolveConfig({
        ...base,
        aichat: { playbookPath: 'bad\0path' },
      })
    ).toThrow(ConfigError);

    expect(() =>
      resolveConfig({
        ...base,
        bot: { ...base.bot, masterUserId: 123 as never },
      })
    ).toThrow(ConfigError);
  });

  it('keeps kiatsu settings as written (defaults live in the module)', () => {
    const config = resolveConfig({
      ...base,
      kiatsu: {
        enabled: true,
        latitude: 36.3219,
        longitude: 139.0033,
        locationName: '高崎市',
        requestTimeoutMs: 10000,
        updateIntervalMs: 600000,
        alertThresholdHpa: -2.0,
        hysteresisHpa: 0.5,
        maxPostsPerDay: 1,
        maxErrorRetries: 5,
        errorCooldownMs: 3600000,
      },
    });

    expect(config.kiatsu?.latitude).toBe(36.3219);
    expect(config.kiatsu?.longitude).toBe(139.0033);
    expect(config.kiatsu?.locationName).toBe('高崎市');
    expect(config.kiatsu?.alertThresholdHpa).toBe(-2.0);
    expect(config.kiatsu?.hysteresisHpa).toBe(0.5);
    expect(config.kiatsu?.maxPostsPerDay).toBe(1);
  });

  it('leaves kiatsu keys unset instead of injecting defaults', () => {
    const config = resolveConfig({ ...base, kiatsu: { enabled: true } });
    expect(config.kiatsu).toEqual({ enabled: true });
  });

  it('rejects kiatsu coordinates outside Open-Meteo JMA MSM Float32 grid acceptance', () => {
    // 実 API で HTTP 400 になる境界値（Float32 等号境界の 119.9375, 119.937501, 150.062499 等を含む）を弾く
    for (const coords of [
      { latitude: 90.1, longitude: 139 },
      { latitude: -90.1, longitude: 139 },
      { latitude: 22.349999, longitude: 139 },
      { latitude: 47.65, longitude: 139 },
      { latitude: 35.6, longitude: 119.9375 },
      { latitude: 35.6, longitude: 119.937501 },
      { latitude: 35.6, longitude: 150.062499 },
      { latitude: 35.6, longitude: 150.0625 },
      { latitude: 0, longitude: 0 },
      { latitude: '36.3' as never, longitude: 139 },
    ]) {
      expect(() => resolveConfig({ ...base, kiatsu: { ...coords } })).toThrow(
        ConfigError
      );
    }

    // 実 API で HTTP 200 になる境界すぐ内側の座標は許可する
    for (const coords of [
      { latitude: 22.35, longitude: 119.93751 },
      { latitude: 47.61, longitude: 139 },
      { latitude: 47.649998, longitude: 150.06249 },
    ]) {
      const config = resolveConfig({
        ...base,
        kiatsu: coords,
      });
      expect(config.kiatsu?.latitude).toBe(coords.latitude);
      expect(config.kiatsu?.longitude).toBe(coords.longitude);
    }
  });

  it('rejects a kiatsu alert threshold that is zero or outside -10..0', () => {
    // 0 は「常時警報」で意味を持たず evaluateAlert が例外にするため弾く
    for (const alertThresholdHpa of [0, 0.1, 2, -10.1]) {
      expect(() =>
        resolveConfig({ ...base, kiatsu: { alertThresholdHpa } })
      ).toThrow(ConfigError);
    }

    // -10 以上 0 未満（開区間）は許可
    for (const alertThresholdHpa of [-0.5, -10, -2.0]) {
      const config = resolveConfig({ ...base, kiatsu: { alertThresholdHpa } });
      expect(config.kiatsu?.alertThresholdHpa).toBe(alertThresholdHpa);
    }
  });

  it('rejects a non-boolean kiatsu.enabled', () => {
    // 文字列 "false" は enabled === false 比較をすり抜けて有効扱いになる
    expect(() =>
      resolveConfig({ ...base, kiatsu: { enabled: 'false' as never } })
    ).toThrow(ConfigError);

    const config = resolveConfig({ ...base, kiatsu: { enabled: false } });
    expect(config.kiatsu?.enabled).toBe(false);
  });

  it('shows kiatsu as running when enabled is unset', () => {
    // モジュールは enabled === false のときだけ停止する（未設定は稼働）。
    // 表示側も同じ扱いにしないと、既存利用者が全員「停止」と誤表示される。
    initConfig(resolveConfig({ ...base, kiatsu: {} }));
    expect(formatPressureSettings()).toContain('✅');
  });

  it('rejects out-of-range kiatsu hysteresis and maxPostsPerDay', () => {
    for (const kiatsu of [
      { hysteresisHpa: -0.1 },
      { hysteresisHpa: 5.1 },
      { maxPostsPerDay: 0 },
      { maxPostsPerDay: 1.5 },
      { maxPostsPerDay: '1' as never },
    ]) {
      expect(() => resolveConfig({ ...base, kiatsu })).toThrow(ConfigError);
    }

    const config = resolveConfig({
      ...base,
      kiatsu: { hysteresisHpa: 0, maxPostsPerDay: 24 },
    });
    expect(config.kiatsu?.hysteresisHpa).toBe(0);
    expect(config.kiatsu?.maxPostsPerDay).toBe(24);
  });
});

describe('loadConfig', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads and validates a TOML file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-config-'));
    dirs.push(dir);
    const file = join(dir, 'config.toml');
    writeFileSync(
      file,
      '[server]\nhost = "https://example.com"\n[bot]\ntoken = "token"\n[features]\nnoting = true\n',
      'utf8'
    );

    const config = loadConfig(file);
    expect(config.server.host).toBe('https://example.com');
    expect(config.server.apiUrl).toBe('https://example.com/api');
    expect(config.features.noting).toBe(true);
  });

  it('throws ConfigError when the file is missing', () => {
    expect(() => loadConfig('/nonexistent/config.toml')).toThrow(ConfigError);
  });

  it('throws ConfigError on invalid TOML', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ai-config-'));
    dirs.push(dir);
    const file = join(dir, 'config.toml');
    writeFileSync(file, 'host = ', 'utf8');

    expect(() => loadConfig(file)).toThrow(ConfigError);
  });
});

describe('kiatsu の数値型', () => {
  it('クォートされたミリ秒指定を拒否する', () => {
    // TOML で errorCooldownMs = "3600000" と書くと文字列になり、
    // タイマー計算で例外になって監視が再開できなくなる。
    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { errorCooldownMs: '3600000' as unknown as number },
      } as Parameters<typeof resolveConfig>[0])
    ).toThrow(/数値で指定してください/);
  });
});

describe('kiatsu の座標指定', () => {
  it('片側だけの座標指定を拒否する', () => {
    // longitude が未指定だと既定値と組み合わされ、意図しない地点になる。
    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { latitude: 36.3219 },
      } as Parameters<typeof resolveConfig>[0])
    ).toThrow(/両方そろえて/);

    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { longitude: 139.0033 },
      } as Parameters<typeof resolveConfig>[0])
    ).toThrow(/両方そろえて/);

    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { latitude: 36.3219, longitude: 139.0033 },
      } as Parameters<typeof resolveConfig>[0])
    ).not.toThrow();
  });
});

describe('kiatsu の追加型・範囲検証', () => {
  it('kiatsu がテーブル以外（boolean 等）なら拒否する', () => {
    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: false,
      } as unknown as Parameters<typeof resolveConfig>[0])
    ).toThrow(/テーブル/);
  });

  it('locationName が文字列以外なら拒否する', () => {
    for (const locationName of [13102, true, ['高崎市']]) {
      expect(() =>
        resolveConfig({
          ...base,
          kiatsu: { locationName },
        } as unknown as Parameters<typeof resolveConfig>[0])
      ).toThrow(/locationName は文字列/);
    }
  });

  it('maxErrorRetries が 0〜100 の整数以外なら拒否する', () => {
    for (const maxErrorRetries of [-1, 1.5, 101, '5', false]) {
      expect(() =>
        resolveConfig({
          ...base,
          kiatsu: { maxErrorRetries },
        } as unknown as Parameters<typeof resolveConfig>[0])
      ).toThrow(/maxErrorRetries/);
    }

    const ok = resolveConfig({
      ...base,
      kiatsu: { maxErrorRetries: 0 },
    });
    expect(ok.kiatsu?.maxErrorRetries).toBe(0);
  });

  it('*Ms が下限未満や 32-bit タイマー上限超えなら拒否し、重複エラーを出さない', () => {
    for (const updateIntervalMs of [0, -100, 1000, 59_999, 2_147_483_648]) {
      expect(() =>
        resolveConfig({
          ...base,
          kiatsu: { updateIntervalMs },
        })
      ).toThrow(ConfigError);
    }

    expect(
      resolveConfig({ ...base, kiatsu: { updateIntervalMs: 60_000 } }).kiatsu
        ?.updateIntervalMs
    ).toBe(60_000);

    // enabled = false で明示的に無効化されているときは無料枠下限で起動を止めない
    expect(
      resolveConfig({
        ...base,
        kiatsu: { enabled: false, updateIntervalMs: 30_000 },
      }).kiatsu?.updateIntervalMs
    ).toBe(30_000);

    try {
      resolveConfig({
        ...base,
        kiatsu: { requestTimeoutMs: 'abc' as unknown as number },
      });
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigError);
      expect((error as ConfigError).issues).toHaveLength(1);
    }
  });
});

describe('kiatsu のヒステリシス', () => {
  it('解除の境界が 0 以上になる幅を拒否する', () => {
    // しきい値 -2.0 に幅 3.0 を足すと +1.0 になり、気圧が上昇しても
    // 解除されず「下がってきています」と上昇量を投稿しうる。
    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { alertThresholdHpa: -2, hysteresisHpa: 3 },
      } as Parameters<typeof resolveConfig>[0])
    ).toThrow(/絶対値以下/);

    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { alertThresholdHpa: -2, hysteresisHpa: 2 },
      } as Parameters<typeof resolveConfig>[0])
    ).not.toThrow();
  });
});

describe('kiatsu の解除境界（既定値を含む）', () => {
  it('しきい値だけを浅く指定しても、既定の幅で境界が 0 を超えたら拒否する', () => {
    // しきい値 -0.2 に既定の幅 0.5 を足すと +0.3 になり、横ばいでも解除されない。
    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { alertThresholdHpa: -0.2 },
      } as Parameters<typeof resolveConfig>[0])
    ).toThrow(/絶対値以下/);

    expect(() =>
      resolveConfig({
        ...base,
        kiatsu: { alertThresholdHpa: -0.2, hysteresisHpa: 0.2 },
      } as Parameters<typeof resolveConfig>[0])
    ).not.toThrow();
  });
});

describe('sentry 設定', () => {
  it('enabled=true では dsn を必須にする', () => {
    for (const dsn of [undefined, '', '   ']) {
      expect(() =>
        resolveConfig({
          ...base,
          sentry: { enabled: true, ...(dsn === undefined ? {} : { dsn }) },
        } as Parameters<typeof resolveConfig>[0])
      ).toThrow(/sentry\.dsn/);
    }

    const config = resolveConfig({
      ...base,
      sentry: { enabled: true, dsn: 'https://public@example.com/1' },
    });
    expect(config.sentry?.dsn).toBe('https://public@example.com/1');
  });

  it('tracesSampleRate は 0〜1 に制限する', () => {
    for (const tracesSampleRate of [-0.1, 1.1]) {
      expect(() =>
        resolveConfig({
          ...base,
          sentry: {
            enabled: true,
            dsn: 'https://public@example.com/1',
            tracesSampleRate,
          },
        } as Parameters<typeof resolveConfig>[0])
      ).toThrow(/tracesSampleRate/);
    }

    expect(
      resolveConfig({
        ...base,
        sentry: {
          enabled: true,
          dsn: 'https://public@example.com/1',
          tracesSampleRate: 0.2,
        },
      }).sentry?.tracesSampleRate
    ).toBe(0.2);
  });
});
