import { resolveConfig } from '../src/config/index.js';

type Obj = Record<string, unknown>;

function obj(value: unknown): Obj {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Obj)
    : {};
}

function withoutKeys(source: Obj, keys: string[]): Obj {
  const out = { ...source };
  for (const key of keys) delete out[key];
  return out;
}

function objOrUndefined(value: unknown): Obj | undefined {
  return value == null ? undefined : obj(value);
}

function withoutKeysOrUndefined(
  value: unknown,
  keys: string[]
): Obj | undefined {
  return value == null ? undefined : withoutKeys(obj(value), keys);
}

/**
 * 既存の振る舞いテストを旧来の最小入力から起こすためのテスト専用アダプタ。
 * config schema 自体のテストはこれを使わず、tests/config.test.ts が正本形式を直接検証する。
 */
export function resolveTestConfig(raw: Obj = {}) {
  const gemini = obj(raw.gemini);
  const aiProvider = obj(raw.aiProvider);
  const aichatInput = obj(raw.aichat);
  const aichatTools = obj(aichatInput.tools);
  const exa = obj(raw.exa);
  const exaTool = obj(exa.tool);

  const aichat = withoutKeys(aichatInput, [
    'llmBudget',
    'misskeyTools',
    'tools',
  ]);

  return resolveConfig({
    server: {
      host: raw.host ?? 'https://example.com',
      name: raw.serverName,
    },
    bot: {
      token: raw.i ?? 'token',
      master: raw.master,
      masterUserId: raw.masterUserId,
      memoryDir: raw.memoryDir,
      names: raw.aiName,
      userAgent: raw.userAgent,
    },
    features: {
      keyword: raw.keywordEnabled,
      reversi: raw.reversiEnabled,
      noting: raw.notingEnabled,
      chart: raw.chartEnabled,
      timeSignal: raw.timeSignalEnabled,
      serverMonitoring: raw.serverMonitoring,
      checkEmojis: raw.checkEmojisEnabled,
      checkEmojisAtOnce: raw.checkEmojisAtOnce,
      maze: raw.mazeEnable,
      poll: raw.pollEnable,
    },
    posting: {
      forceNonPublic: raw.postNotPublic,
      defaultVisibility: raw.defaultVisibility,
    },
    follow: {
      allowedHosts: raw.followAllowedHosts,
      excludeInstances: raw.followExcludeInstances,
    },
    mecab: {
      path: raw.mecab,
      dictionaryPath: raw.mecabDic,
    },
    llm: {
      openai:
        objOrUndefined(aiProvider.openai) ??
        (gemini.apiKey != null ? { apiKey: gemini.apiKey } : undefined),
      budget: objOrUndefined(aichatInput.llmBudget),
    },
    aichat: {
      ...aichat,
      autoNote: objOrUndefined(gemini.autoNote),
      randomTalk: objOrUndefined(gemini.randomTalk),
      chat: objOrUndefined(gemini.chat),
      tools: {
        maxRounds: aichatTools.maxRounds ?? exaTool.maxRounds,
        misskey:
          objOrUndefined(aichatTools.misskey) ??
          objOrUndefined(aichatInput.misskeyTools),
        mcpServers: objOrUndefined(aichatTools.mcpServers),
      },
    },
    integrations: {
      exa: withoutKeysOrUndefined(raw.exa, ['tool']),
      kagi: objOrUndefined(raw.kagi),
    },
    earthquakeWarning: objOrUndefined(raw.earthquakeWarning),
    kiatsu: objOrUndefined(raw.kiatsu),
    weather: {
      place: raw.weatherAutoNotePref,
      postHour: raw.weatherAutoNoteHour,
    },
    updateChecker: objOrUndefined(raw.updateChecker),
    info: objOrUndefined(raw.info),
  } as unknown as Parameters<typeof resolveConfig>[0]);
}
