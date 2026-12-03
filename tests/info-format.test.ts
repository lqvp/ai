import { afterEach, describe, expect, it } from 'vitest';
import { initConfig } from '../src/config/index.js';
import { getVersion, initializeVersion } from '../src/modules/info/gc.js';
import {
  formatMasterInfo,
  formatPublicInfo,
  isInfoCommandText,
  type InfoSnapshot,
} from '../src/modules/info/format.js';
import { resolveTestConfig } from './test-config.js';

const BASE = {
  host: 'https://example.com',
  i: 'token',
} as const;

function makeSnapshot(overrides: Partial<InfoSnapshot> = {}): InfoSnapshot {
  return {
    botName: 'ツナ',
    version: '3.8.0-lqvp',
    host: 'https://example.com',
    serverName: 'example',
    startedAt: new Date('2026-01-01T00:00:00Z'),
    uptimeSeconds: 90061,
    nodeVersion: 'v22.0.0',
    platform: 'linux',
    arch: 'x64',
    osRelease: '6.8.0',
    cpuModel: 'Test CPU',
    cpuCount: 4,
    loadAverage: [0.1, 0.2, 0.3],
    systemMemoryUsed: 4 * 1024 ** 3,
    systemMemoryTotal: 8 * 1024 ** 3,
    eventLoopDelayMs: 1,
    eventLoopIntervalMs: 1000,
    memory: {
      rss: 120 * 1024 ** 2,
      heapUsed: 40 * 1024 ** 2,
      heapTotal: 80 * 1024 ** 2,
      external: 2 * 1024 ** 2,
    },
    database: { collections: 8, documents: 123, size: 1024 ** 2 },
    modules: {
      active: ['aichat', 'info', 'weather'],
      disabled: ['server'],
      failed: [],
      notRun: [],
    },
    ...overrides,
  };
}

describe('info formatter', () => {
  afterEach(() => {
    initConfig(resolveTestConfig(BASE));
  });

  it('公開用は基本情報だけを返し、診断情報を出さない', () => {
    initConfig(resolveTestConfig(BASE));
    const text = formatPublicInfo(makeSnapshot());

    expect(text).toContain('ツナ');
    expect(text).toContain('3.8.0-lqvp');
    expect(text).toContain('1日1時間1分');
    expect(text).toContain('稼働中');
    expect(text).not.toContain('Heap');
    expect(text).not.toContain('動作設定');
    expect(text).not.toContain('Load average');
  });

  it('master用は運用に必要な状態を構造化して返す', () => {
    initConfig(
      resolveTestConfig({
        ...BASE,
        aiProvider: {
          openai: {
            apiKey: 'llm-secret',
            model: 'test-model',
          },
        },
        aichat: {
          enabled: true,
          tools: { maxRounds: 8 },
        },
        kagi: {
          enabled: true,
          apiKey: 'kagi-secret',
          search: { enabled: true },
          read: { enabled: true },
        },
        exa: {
          enabled: false,
          apiKey: 'exa-secret',
        },
      })
    );

    const text = formatMasterInfo(makeSnapshot());

    expect(text).toContain('システム情報');
    expect(text).toContain('🩺 **ヘルス**');
    expect(text).toContain('✅ 正常');
    expect(text).toContain('maxRounds: 8');
    expect(text).toContain('test-model');
    expect(text).toContain('Kagi(search/read)');
    expect(text).toContain('Exa(off)');
    expect(text).toContain('有効: 3/4');
    expect(text).toContain('無効: server');
    expect(text).toContain('`aichat` `info` `weather`');
    expect(text).not.toContain('llm-secret');
    expect(text).not.toContain('kagi-secret');
    expect(text).not.toContain('exa-secret');
  });

  it('package.jsonのバージョンを取得できる', () => {
    initializeVersion();

    expect(getVersion()).not.toBe('development');
    expect(getVersion()).not.toBe('unknown');
  });

  it('wanderのlegacy fallbackとAPI key未設定を実態どおり表示する', () => {
    initConfig(
      resolveTestConfig({
        ...BASE,
        aiProvider: { openai: { apiKey: 'llm-secret' } },
        gemini: { randomTalk: { enabled: true }, autoNote: { enabled: true } },
        kagi: { enabled: true },
      })
    );

    const text = formatMasterInfo(makeSnapshot());

    expect(text).toContain('wander: 有効');
    expect(text).toContain('自動ノート: 有効(wanderにより抑制)');
    expect(text).toContain('反応追跡: 有効');
    expect(text).toContain('Kagi(key未設定)');
  });

  it('infoコマンドだけを拾い、URL中のinfoqなどは無視する', () => {
    expect(isInfoCommandText('info')).toBe(true);
    expect(isInfoCommandText('INFO 教えて')).toBe(true);
    expect(isInfoCommandText('/info')).toBe(true);
    expect(isInfoCommandText('/info 教えて')).toBe(true);
    expect(isInfoCommandText('ねえ info ちょうだい')).toBe(true);
    expect(isInfoCommandText('https://infoq.com/jp/news')).toBe(false);
    expect(isInfoCommandText('information')).toBe(false);
  });

  it('異常兆候と起動失敗モジュールをhealthに反映する', () => {
    initConfig(resolveTestConfig(BASE));
    const text = formatMasterInfo(
      makeSnapshot({
        memory: {
          rss: 500 * 1024 ** 2,
          heapUsed: 90 * 1024 ** 2,
          heapTotal: 100 * 1024 ** 2,
          external: 1,
        },
        modules: {
          active: ['info'],
          disabled: [],
          failed: ['weather'],
          notRun: [],
        },
      })
    );

    expect(text).toContain('🚨 要確認');
    expect(text).toContain('heap使用率が高い');
    expect(text).toContain('起動失敗モジュールあり');
    expect(text).toContain('起動失敗: weather');
  });
});
