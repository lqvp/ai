import { afterEach, describe, expect, it } from 'vitest';
import { initConfig } from '../src/config/index.js';
import {
  isInfoCommandText,
  parseInfoCommand,
} from '../src/modules/info/format.js';
import { getVersion, initializeVersion } from '../src/modules/info/gc.js';
import {
  renderMasterFull,
  renderMasterSummary,
  renderModuleDetails,
  renderPublicInfo,
} from '../src/modules/info/render.js';
import type { InfoSnapshot } from '../src/modules/info/types.js';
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
    gc: {
      totalGCCount: 10,
      totalGCTime: 20,
      lastGCType: 'scavenge',
      lastGCDuration: 1,
    },
    modules: {
      active: ['aichat', 'info', 'weather'],
      disabled: ['server'],
      failed: [],
      notRun: [],
    },
    ...overrides,
  };
}

describe('info renderer', () => {
  afterEach(() => {
    initConfig(resolveTestConfig(BASE));
  });

  it('公開用は状態だけを短く返し、診断情報を出さない', () => {
    initConfig(resolveTestConfig(BASE));
    const text = renderPublicInfo(makeSnapshot());

    expect(text).toContain('ツナ');
    expect(text).toContain('✅ 稼働中');
    expect(text).toContain('`3.8.0-lqvp`');
    expect(text).toContain('1日1時間1分');
    expect(text).not.toContain('heap');
    expect(text).not.toContain('動作');
    expect(text).not.toContain('Load average');
  });

  it('master向けsummaryは健全性中心で、詳細はfullへ誘導する', () => {
    initConfig(
      resolveTestConfig({
        ...BASE,
        aiProvider: {
          openai: {
            apiKey: 'llm-secret',
            model: 'test-model',
          },
        },
        kagi: {
          enabled: true,
          apiKey: 'kagi-secret',
          search: { enabled: true },
          read: { enabled: true },
        },
        exa: { enabled: false },
        aichat: {
          tools: { maxRounds: 8 },
        },
      })
    );
    const text = renderMasterSummary(makeSnapshot());

    expect(text).toContain('💾 **ツナ ステータス** — ✅ 正常');
    expect(text).toContain('最大8ラウンド');
    expect(text).toContain('test-model');
    expect(text).toContain('Kagi search+read');
    expect(text).toContain('Exa off');
    expect(text).toContain('有効 3/4');
    expect(text).toContain('`info full` で詳細');
    expect(text).not.toContain('llm-secret');
    expect(text).not.toContain('kagi-secret');
    expect(text).not.toContain('Test CPU');
  });

  it('fullはホスト・設定・監視の詳細を返す', () => {
    initConfig(
      resolveTestConfig({
        ...BASE,
        kiatsu: {
          enabled: true,
          locationName: '高崎市',
          latitude: 36.3219,
          longitude: 139.0033,
        },
      })
    );
    const text = renderMasterFull(makeSnapshot());

    expect(text).toContain('💾 **ツナ 診断情報**');
    expect(text).toContain('Test CPU');
    expect(text).toContain('ホスト');
    expect(text).toContain('AI / Web');
    expect(text).toContain('基本機能');
    expect(text).toContain('高崎市');
    expect(text).not.toContain('36.3219');
    expect(text).not.toContain('139.0033');
  });

  it('modulesは状態ごとのモジュール名を返す', () => {
    initConfig(resolveTestConfig(BASE));
    const text = renderModuleDetails(makeSnapshot());

    expect(text).toContain('有効 (3)');
    expect(text).toContain('`aichat`');
    expect(text).toContain('無効 (1): server');
    expect(text).toContain('起動失敗 (0): なし');
  });

  it('高負荷と起動失敗があると要確認になる', () => {
    initConfig(resolveTestConfig(BASE));
    const text = renderMasterSummary(
      makeSnapshot({
        memory: {
          rss: 200 * 1024 ** 2,
          heapUsed: 76 * 1024 ** 2,
          heapTotal: 80 * 1024 ** 2,
          external: 2 * 1024 ** 2,
        },
        systemMemoryUsed: 7.5 * 1024 ** 3,
        modules: {
          active: ['info'],
          disabled: [],
          failed: ['aichat'],
          notRun: [],
        },
      })
    );

    expect(text).toContain('🚨 要確認');
  });

  it('package.jsonのバージョンを取得できる', () => {
    initializeVersion();

    expect(getVersion()).not.toBe('development');
    expect(getVersion()).not.toBe('unknown');
  });
});

describe('info command parser', () => {
  it('infoコマンドとサブコマンドを解釈する', () => {
    expect(parseInfoCommand('info')).toBe('summary');
    expect(parseInfoCommand('/info')).toBe('summary');
    expect(parseInfoCommand('info full')).toBe('full');
    expect(parseInfoCommand('/info detail')).toBe('full');
    expect(parseInfoCommand('info modules')).toBe('modules');
    expect(parseInfoCommand('info module')).toBe('modules');
    expect(parseInfoCommand('info 教えて')).toBe('summary');
    expect(parseInfoCommand('info教えて')).toBe('summary');
    expect(parseInfoCommand('info！')).toBe('summary');
    expect(parseInfoCommand('info?')).toBe('summary');
  });

  it('URL中のinfoqやinformationには反応しない', () => {
    expect(isInfoCommandText('INFO 教えて')).toBe(true);
    expect(isInfoCommandText('ねえ info ちょうだい')).toBe(true);
    expect(isInfoCommandText('https://infoq.com/jp/news')).toBe(false);
    expect(isInfoCommandText('https://example.com/info')).toBe(false);
    expect(isInfoCommandText('information')).toBe(false);
    expect(isInfoCommandText('info.example.com について教えて')).toBe(false);
    expect(isInfoCommandText('info@example.com について教えて')).toBe(false);
    expect(parseInfoCommand('info.example.com /info full')).toBe('full');
  });
});
