import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type Ai from '../src/ai.js';
import type { PostParam } from '../src/api/APIClient.js';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';
import EarthquakeModule from '../src/modules/earthquake_warning/index.js';
import type {
  P2PQuakeEarthquakeData,
  WolfxEarthquakeData,
  WolfxEarthquakeListData,
  WolfxEarthquakeListEntry,
  WolfxTsunamiData,
} from '../src/modules/earthquake_warning/types.js';

const BASE_CONFIG = {
  host: 'https://example.com',
  i: 'test-token',
};

type Harness = {
  loadPersistedState(): void;
  processEarthquakeData(data: WolfxEarthquakeData): Promise<void>;
  processEarthquakeInfoData(data: WolfxEarthquakeListData): Promise<void>;
  handleP2PQuakeEarthquakeData(data: unknown): Promise<void>;
  processWolfxTsunamiData(data: unknown): Promise<void>;
  processWolfxSpecialEqData(data: unknown): Promise<void>;
  shouldUseP2PTsunamiFallback(now?: number): boolean;
  cleanupState(): void;
};

function createHarness(persistedData: Record<string, unknown> = {}) {
  initConfig(
    resolveTestConfig({
      ...BASE_CONFIG,
      earthquakeWarning: {
        enabled: true,
        minIntensityThreshold: 3,
        minMagnitudeForWeak: 4.0,
      },
    })
  );

  const doc = {
    module: 'earthquake_warning',
    data: structuredClone(persistedData),
  };
  const posts: PostParam[] = [];
  const logs: string[] = [];
  const post = vi.fn(async (param: PostParam) => {
    posts.push(param);
    return { id: `note-${posts.length}` };
  });
  const save = vi.fn();
  const log = vi.fn((message: string) => {
    logs.push(message);
  });

  const mod = new EarthquakeModule();
  mod.init({
    post,
    log,
    repos: {
      moduleData: {
        ensure: () => doc,
        save,
      },
    },
  } as unknown as Ai);

  const harness = mod as unknown as Harness;
  harness.loadPersistedState();
  return { mod, harness, doc, posts, logs, post, save };
}

const earthquake = (
  overrides: Partial<WolfxEarthquakeData> = {}
): WolfxEarthquakeData => ({
  type: 'jma_eew',
  Title: '緊急地震速報',
  CodeType: 'Detail',
  Issue: { Source: '気象庁', Status: '通常' },
  EventID: '20261129175203',
  Serial: 1,
  AnnouncedTime: '2026/11/29 17:52:40',
  OriginTime: '2026/11/29 17:52:00',
  Hypocenter: '熊本県天草・芦北地方',
  Latitude: 32.3,
  Longitude: 130.5,
  Magnitude: 5.0,
  Depth: 10,
  MaxIntensity: '4',
  Accuracy: { Epicenter: '', Depth: '', Magnitude: '' },
  isSea: false,
  isTraining: false,
  isAssumption: false,
  isWarn: false,
  isFinal: false,
  isCancel: false,
  OriginalText: '',
  ...overrides,
});

const earthquakeInfoEntry = (
  overrides: Partial<WolfxEarthquakeListEntry> = {}
): WolfxEarthquakeListEntry => ({
  Title: '震源・震度情報',
  EventID: '20261129175203',
  time: '2026/11/29 17:52',
  time_full: '2026/11/29 17:52:00',
  location: '熊本県天草・芦北地方',
  magnitude: '5.0',
  shindo: '4',
  depth: '10km',
  latitude: '32.3',
  longitude: '130.5',
  info: 'この地震による津波の心配はありません。',
  ...overrides,
});

const p2pEarthquake = (
  overrides: Partial<P2PQuakeEarthquakeData> = {}
): P2PQuakeEarthquakeData => ({
  id: 'p2p-detail-1',
  code: 551,
  time: '2026/11/29 17:55:00.000',
  issue: {
    source: '気象庁',
    time: '2026/11/29 17:55:00',
    type: 'DetailScale',
    correct: 'None',
  },
  earthquake: {
    time: '2026/11/29 17:52:00',
    maxScale: 40,
    domesticTsunami: 'None',
    foreignTsunami: 'Unknown',
    hypocenter: {
      name: '熊本県天草・芦北地方',
      depth: 10,
      latitude: 32.3,
      longitude: 130.5,
      magnitude: 5.0,
    },
  },
  points: [
    { pref: '熊本県', addr: '熊本中央区大江', scale: 40, isArea: false },
    { pref: '熊本県', addr: '宇城市不知火町', scale: 30, isArea: false },
  ],
  comments: { freeFormComment: '' },
  ...overrides,
});

const wolfxTsunami = (
  overrides: Partial<WolfxTsunamiData> = {}
): WolfxTsunamiData => ({
  type: 'jma_tsunami',
  status: 'active',
  reason: 'official_snapshot',
  trusted: true,
  validUntil: '2026-11-29T09:30:00.000Z',
  report: {
    id: 'tsunami-report-1',
    product: 'VTSE41',
    time: '2026-11-29T08:55:00.000Z',
    status: 'issued',
    issuedAt: '2026-11-29T08:55:30.000Z',
    title: '津波警報・津波予報',
    eventIds: ['20261129175203'],
  },
  areas: [
    {
      code: '800',
      name: '沖縄本島地方',
      level: 'warning',
      kind: '51',
      firstWave: { time: '2026-11-29T09:30:00.000Z' },
      maxWave: { height: 3, text: '３ｍ' },
    },
  ],
  observations: [],
  comments: { warning: 'ただちに避難してください。' },
  ...overrides,
});

describe('earthquake_warning module state machine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-29T08:53:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('ignores duplicate and out-of-order reports by Serial', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeData(earthquake({ Serial: 0 }));
    expect(posts).toHaveLength(1);

    await harness.processEarthquakeData(earthquake({ Serial: 2 }));
    expect(posts).toHaveLength(2);
    expect(posts[1].replyId).toBe('note-1');

    await harness.processEarthquakeData(earthquake({ Serial: 3 }));
    expect(posts).toHaveLength(3);
    expect(posts[2].replyId).toBe('note-2');
  });

  it('cancels EEW without asserting that no shaking occurred', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeData(
      earthquake({ Serial: 2, isCancel: true })
    );

    expect(posts).toHaveLength(2);
    expect(posts[1].text).toContain(
      'さきほどの緊急地震速報は取り消されました。最新の公式情報を確認してください。'
    );
    expect(posts[1].text).not.toContain('実際の揺れはなかった');
    expect(posts[1].text).toContain(
      '出典：気象庁（Wolfx API経由・加工して表示 / 非公式Bot）'
    );
  });

  it('ignores non-normal JMA issue statuses even when isTraining is false', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(
      earthquake({
        isTraining: false,
        Issue: { Source: '気象庁', Status: '訓練' },
      })
    );

    expect(posts).toHaveLength(0);
  });

  it('does not post updates after the final report', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeData(
      earthquake({ Serial: 2, isFinal: true })
    );
    await harness.processEarthquakeData(earthquake({ Serial: 3 }));

    expect(posts).toHaveLength(2);
    expect(posts[1].text).toContain('【最終報】');
  });

  it('restores active events from module data and threads later reports', async () => {
    const first = createHarness();
    await first.harness.processEarthquakeData(earthquake({ Serial: 1 }));

    expect(first.doc.data.activeEvents).toMatchObject({
      '20261129175203': {
        initialPostId: 'note-1',
        lastSerial: 1,
      },
    });

    const second = createHarness(first.doc.data);
    await second.harness.processEarthquakeData(earthquake({ Serial: 2 }));

    expect(second.posts).toHaveLength(1);
    expect(second.posts[0].replyId).toBe('note-1');
  });

  it('ignores stale first reports without ignoring fresh reports', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(
      earthquake({ EventID: 'stale', AnnouncedTime: '2026/11/29 17:20:00' })
    );
    await harness.processEarthquakeData(earthquake({ EventID: 'fresh' }));

    expect(posts).toHaveLength(1);
  });

  it('uses the first earthquake info payload as a baseline, then posts only changes', async () => {
    const { harness, posts } = createHarness();
    const firstEntry = earthquakeInfoEntry();

    await harness.processEarthquakeInfoData({ No1: firstEntry });
    expect(posts).toHaveLength(0);

    await harness.processEarthquakeInfoData({ No1: firstEntry });
    expect(posts).toHaveLength(0);

    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ magnitude: '5.1' }),
    });
    expect(posts).toHaveLength(1);
    expect(posts[0].text).toContain('【地震情報】震源・震度情報');
  });

  it('posts confirmed earthquake information to the matching EEW thread', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ EventID: 'baseline-event' }),
    });
    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ shindo: '2', magnitude: '2.8' }),
    });

    expect(posts).toHaveLength(2);
    expect(posts[1].replyId).toBe('note-1');
  });

  it('posts detailed P2P earthquake information to the latest EEW reply', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeData(earthquake({ Serial: 2 }));
    await harness.handleP2PQuakeEarthquakeData(p2pEarthquake());

    expect(posts).toHaveLength(3);
    expect(posts[2].replyId).toBe('note-2');
    expect(posts[2].text).toContain('**主な観測点**');
    expect(posts[2].text).toContain('熊本県 熊本中央区大江: 震度4');
  });

  it('threads a later P2P detail into an earlier Wolfx summary', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ EventID: 'baseline-event' }),
    });
    await harness.processEarthquakeInfoData({ No1: earthquakeInfoEntry() });
    expect(posts).toHaveLength(1);

    await harness.handleP2PQuakeEarthquakeData(p2pEarthquake());

    expect(posts).toHaveLength(2);
    expect(posts[1].replyId).toBe('note-1');
  });

  it('deduplicates P2P detail ids and suppresses duplicate Wolfx summaries', async () => {
    const { harness, posts } = createHarness();
    const detail = p2pEarthquake();

    await harness.handleP2PQuakeEarthquakeData(detail);
    await harness.handleP2PQuakeEarthquakeData(detail);
    expect(posts).toHaveLength(1);

    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ EventID: 'baseline-event' }),
    });
    await harness.processEarthquakeInfoData({ No1: earthquakeInfoEntry() });
    expect(posts).toHaveLength(1);

    await harness.processEarthquakeInfoData({ No1: earthquakeInfoEntry() });
    expect(posts).toHaveLength(1);

    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ magnitude: '5.1' }),
    });
    expect(posts).toHaveLength(2);
    expect(posts[1].replyId).toBe('note-1');
  });

  it('links baseline earthquake entries to an existing P2P detail before updates', async () => {
    const { harness, posts } = createHarness();

    await harness.handleP2PQuakeEarthquakeData(p2pEarthquake());
    await harness.processEarthquakeInfoData({ No1: earthquakeInfoEntry() });
    expect(posts).toHaveLength(1);

    await harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ magnitude: '5.1' }),
    });

    expect(posts).toHaveLength(2);
    expect(posts[1].replyId).toBe('note-1');
  });

  it('restores detailed post links across restart before earthquake updates', async () => {
    const first = createHarness();
    await first.harness.handleP2PQuakeEarthquakeData(p2pEarthquake());

    const second = createHarness(first.doc.data);
    await second.harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry(),
    });
    await second.harness.processEarthquakeInfoData({
      No1: earthquakeInfoEntry({ magnitude: '5.1' }),
    });

    expect(second.posts).toHaveLength(1);
    expect(second.posts[0].replyId).toBe('note-1');
  });

  it('posts trusted Wolfx tsunami information to the matching EEW thread once', async () => {
    const { harness, posts } = createHarness();

    await harness.processEarthquakeData(earthquake({ Serial: 1 }));
    await harness.processEarthquakeData(earthquake({ Serial: 2 }));
    const tsunami = wolfxTsunami();
    await harness.processWolfxTsunamiData(tsunami);
    await harness.processWolfxTsunamiData(tsunami);
    await harness.processWolfxTsunamiData({
      ...tsunami,
      validUntil: '2026-11-29T09:40:00.000Z',
      md5: 'renewed-trust-deadline',
    });

    expect(posts).toHaveLength(3);
    expect(posts[2].replyId).toBe('note-2');
    expect(posts[2].text).toContain('津波警報');
    expect(posts[2].text).toContain('沖縄本島地方');
  });

  it('does not post expired or untrusted Wolfx tsunami information', async () => {
    const { harness, posts, logs } = createHarness();
    const expired = wolfxTsunami({
      validUntil: '2026-11-29T08:00:00.000Z',
    });

    await harness.processWolfxTsunamiData(expired);
    await harness.processWolfxTsunamiData(expired);
    await harness.processWolfxTsunamiData(wolfxTsunami({ trusted: false }));

    expect(posts).toHaveLength(0);
    expect(
      logs.filter((log) => log.includes('信頼期限切れ/未確認'))
    ).toHaveLength(1);
  });

  it('chains cleared tsunami information to the previous tsunami post', async () => {
    const { harness, posts } = createHarness();
    const first = wolfxTsunami();

    await harness.processWolfxTsunamiData(first);
    await harness.processWolfxTsunamiData(
      wolfxTsunami({
        status: 'cleared',
        report: { ...first.report, id: 'tsunami-report-2' },
        areas: [
          {
            name: '沖縄本島地方',
            level: 'cleared',
            kind: '60',
            previousKind: '51',
          },
        ],
      })
    );

    expect(posts).toHaveLength(2);
    expect(posts[1].replyId).toBe('note-1');
    expect(posts[1].text).toContain('解除');
  });

  it('ignores P2P scale-only reports that lack hypocenter details', async () => {
    const { harness, posts } = createHarness();
    const scaleOnly = p2pEarthquake();
    scaleOnly.issue.type = 'ScalePrompt';
    scaleOnly.earthquake.hypocenter = {
      name: '',
      depth: -1,
      latitude: -200,
      longitude: -200,
      magnitude: -1,
    };

    await harness.handleP2PQuakeEarthquakeData(scaleOnly);

    expect(posts).toHaveLength(0);
  });

  it('uses P2P tsunami fallback only after Wolfx startup grace expires', () => {
    const { harness } = createHarness();
    const mutable = harness as unknown as Record<string, unknown>;
    const now = Date.now();
    mutable.wolfxTsunamiStartedAt = now;
    mutable.lastWolfxTsunamiHeartbeat = now;

    expect(harness.shouldUseP2PTsunamiFallback(now + 5_000)).toBe(false);
    expect(harness.shouldUseP2PTsunamiFallback(now + 11_000)).toBe(true);

    mutable.wolfxTsunami = { isOpen: () => true };
    mutable.lastWolfxTsunamiHeartbeat = now + 11_000;
    mutable.wolfxTsunamiTrustedUntil = now + 30_000;
    expect(harness.shouldUseP2PTsunamiFallback(now + 20_000)).toBe(false);
    expect(harness.shouldUseP2PTsunamiFallback(now + 31_000)).toBe(true);
  });

  it('baselines Wolfx special earthquake reports and posts only changes', async () => {
    const { harness, posts } = createHarness();
    const report = {
      id: 'vyse60-1',
      product: 'VYSE60',
      time: '2026-11-29T12:00:00.000Z',
      status: 'issued',
      title: '北海道・三陸沖後発地震注意情報',
      text: '大きな地震に注意してください。',
    };

    await harness.processWolfxSpecialEqData({
      type: 'jma_special_eq',
      reports: [report],
    });
    expect(posts).toHaveLength(0);

    await harness.processWolfxSpecialEqData({
      type: 'jma_special_eq',
      reports: [{ ...report, id: 'vyse60-2', text: '更新された解説です。' }],
    });

    expect(posts).toHaveLength(1);
    expect(posts[0].text).toContain('北海道・三陸沖後発地震注意情報');
    expect(posts[0].text).toContain('更新された解説です。');
  });

  it('cleans up stale active events', async () => {
    const stale = earthquake({ Serial: 1 });
    const { harness, doc } = createHarness({
      activeEvents: {
        stale: {
          eventId: 'stale',
          initialPostId: 'note-old',
          lastUpdate: Date.now() - 3 * 60 * 60 * 1000,
          reportCount: 1,
          lastSerial: 1,
          isFinal: false,
          isCancel: false,
        },
      },
      lastEarthquakeData: { stale },
    });

    harness.cleanupState();
    expect(doc.data.activeEvents).toEqual({});
    expect(doc.data.lastEarthquakeData).toEqual({});
  });
});
