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
 * 既存の振る舞いテストを v1 風の最小入力から起こすためのテスト専用アダプタ。
 * config schema 自体のテストはこれを使わず、tests/config.test.ts が v2 入力を直接検証する。
 */
export function resolveTestConfig(raw: Obj = {}) {
  const gemini = obj(raw.gemini);
  const aiProvider = obj(raw.aiProvider);
  const aichatInput = obj(raw.aichat);
  const aichatTools = obj(aichatInput.tools);
  const exa = obj(raw.exa);
  const jina = obj(raw.jina);
  const exaTool = obj(exa.tool);
  const jinaTool = obj(jina.tool);

  const geminiProvider = withoutKeysOrUndefined(raw.gemini, [
    'autoNote',
    'randomTalk',
    'chat',
  ]);
  const aichat = withoutKeys(aichatInput, [
    'llmBudget',
    'misskeyTools',
    'tools',
  ]);

  return resolveConfig({
    configVersion: 2,
    core: {
      host: raw.host ?? 'https://example.com',
      token: raw.i ?? 'token',
      master: raw.master,
      masterUserId: raw.masterUserId,
      memoryDir: raw.memoryDir,
      serverName: raw.serverName,
      aiName: raw.aiName,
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
      provider: aiProvider.provider,
      openai: objOrUndefined(aiProvider.openai),
      gemini: geminiProvider,
      budget: objOrUndefined(aichatInput.llmBudget),
    },
    aichat: {
      ...aichat,
      autoNote: objOrUndefined(gemini.autoNote),
      randomTalk: objOrUndefined(gemini.randomTalk),
      chat: objOrUndefined(gemini.chat),
      tools: {
        maxRounds:
          aichatTools.maxRounds ?? exaTool.maxRounds ?? jinaTool.maxRounds,
        misskey: objOrUndefined(aichatInput.misskeyTools),
      },
    },
    integrations: {
      exa: withoutKeysOrUndefined(raw.exa, ['tool']),
      jina: withoutKeysOrUndefined(raw.jina, ['tool']),
      imagen: objOrUndefined(raw.imagen),
      veo: objOrUndefined(raw.veo),
    },
    earthquakeWarning: objOrUndefined(raw.earthquakeWarning),
    kiatsu: objOrUndefined(raw.kiatsu),
    weather: {
      autoNotePref: raw.weatherAutoNotePref,
      autoNoteHour: raw.weatherAutoNoteHour,
    },
    updateChecker: objOrUndefined(raw.updateChecker),
    info: objOrUndefined(raw.info),
  } as Parameters<typeof resolveConfig>[0]);
}
