import { describe, expect, it } from 'vitest';
import {
  convertIntensityDisplay,
  convertIntensityToNumber,
  convertTsunamiGrade,
  formatIntensityBadge,
  formatJSTDateTime,
  formatP2PDateTime,
  formatTsunamiArea,
  generateEarthquakeMessage,
  generateEarthquakeInfoMessage,
  generateP2PQuakeEarthquakeInfoMessage,
  generateTsunamiMessage,
  generateWolfxTsunamiMessage,
  parseJSTDateTime,
  randomChoice,
} from '../src/modules/earthquake_warning/format.js';
import type { WolfxEarthquakeData } from '../src/modules/earthquake_warning/types.js';

const quake: WolfxEarthquakeData = {
  type: 'jma_eew',
  Title: '緊急地震速報',
  CodeType: 'Detail',
  Issue: { Source: '気象庁', Status: '通常' },
  EventID: '20260101000000',
  Serial: 1,
  AnnouncedTime: '2026-01-01T00:00:00+09:00',
  OriginTime: '2026-01-01T00:00:00+09:00',
  Hypocenter: '千葉県北西部',
  Latitude: 35.5,
  Longitude: 140,
  Magnitude: 5.2,
  Magunitude: 5.2,
  Depth: 60,
  MaxIntensity: '4',
  Accuracy: { Epicenter: '±10km', Depth: '±10km', Magnitude: '±0.2' },
  isSea: false,
  isTraining: false,
  isAssumption: false,
  isWarn: false,
  isFinal: false,
  isCancel: false,
  OriginalText: '',
};

describe('earthquake intensity helpers', () => {
  it('converts intensity strings to numbers', () => {
    expect(convertIntensityToNumber('7')).toBe(7);
    expect(convertIntensityToNumber('6-')).toBe(6);
    expect(convertIntensityToNumber('6強')).toBe(6);
    expect(convertIntensityToNumber('5+')).toBe(5);
    expect(convertIntensityToNumber('')).toBe(0);
  });

  it('converts +/- to 弱/強', () => {
    expect(convertIntensityDisplay('5-')).toBe('5弱');
    expect(convertIntensityDisplay('6+')).toBe('6強');
    expect(convertIntensityDisplay('4')).toBe('4');
  });

  it('converts tsunami grades', () => {
    expect(convertTsunamiGrade('MajorWarning')).toBe('大津波警報');
    expect(convertTsunamiGrade('Warning')).toBe('津波警報');
    expect(convertTsunamiGrade('Watch')).toBe('津波注意報');
    expect(convertTsunamiGrade(undefined)).toBe('不明');
  });

  it('formats dates in JST', () => {
    expect(formatJSTDateTime(new Date('2026-01-01T00:00:00Z'))).toContain(
      '09:00:00'
    );
    expect(formatP2PDateTime('invalid')).toBe('invalid JST');
    expect(parseJSTDateTime('2026/11/29 17:52:40').toISOString()).toBe(
      '2026-11-29T08:52:40.000Z'
    );
    expect(formatP2PDateTime('2026/11/29 17:52:40')).toContain(
      '2026/11/29 17:52:40'
    );
  });

  it('picks deterministic items', () => {
    expect(randomChoice(['a'])).toBe('a');
  });
});

describe('earthquake messages', () => {
  it('formats a tsunami advisory', () => {
    const text = generateTsunamiMessage({
      id: '1',
      code: 551,
      time: '2026-01-01T00:00:00+09:00',
      cancelled: false,
      issue: {
        source: '気象庁',
        time: '2026-01-01T00:00:00+09:00',
        type: '発表',
      },
      areas: [
        { grade: 'Warning', name: '伊豆諸島', immediate: true },
        { grade: 'Watch', name: '小笠原諸島' },
      ],
    });
    expect(text).toContain('気象庁から津波警報が発表されました');
    expect(text).toContain('津波警報 1地域');
    expect(text).toContain('伊豆諸島');
    expect(text).toContain(
      '出典：気象庁（P2P地震情報経由・加工して表示 / 非公式Bot）'
    );
    expect(text).toContain('直ちに津波来襲');
  });

  it('formats a cancellation', () => {
    const text = generateTsunamiMessage({
      id: '2',
      code: 552,
      time: '2026-01-01T00:00:00+09:00',
      cancelled: true,
      issue: { time: '2026-01-01T00:00:00+09:00', type: '解除' },
    });
    expect(text).toContain('津波警報・注意報等は解除されました');
    expect(text).toContain(
      '出典：気象庁（P2P地震情報経由・加工して表示 / 非公式Bot）'
    );
  });

  it('formats a first earthquake report', () => {
    const text = generateEarthquakeMessage(quake, true);
    expect(text).toContain('**震源地** 千葉県北西部付近');
    expect(text).toContain(
      '**最大予測震度** $[bg.color=fae696 $[fg.color=000000 **震度4**]]'
    );
    expect(text).toContain('**マグニチュード** 5.2');
    expect(text).toContain('**震源の深さ** 約60km');
    expect(text).toContain(
      '──────────\n**2026/01/01 00:00:00 JST、気象庁 緊急地震速報（予報）を受信しました**'
    );
    expect(text).toContain(
      '出典：気象庁（Wolfx API経由・加工して表示 / 非公式Bot）'
    );
  });

  it('labels EEW warnings explicitly as JMA warnings', () => {
    const text = generateEarthquakeMessage({ ...quake, isWarn: true }, true);
    expect(text).toContain('気象庁 緊急地震速報（警報）を受信しました');
    expect(text).toContain('警報対象地域では強い揺れに警戒してください');
  });

  it('shows update deltas against previous report', () => {
    const previous = {
      ...quake,
      Magnitude: 4.8,
      Magunitude: 4.8,
      Depth: 50,
    };
    const text = generateEarthquakeMessage(
      { ...quake, MaxIntensity: '5-' },
      false,
      previous
    );
    expect(text).toContain('マグニチュード: 4.8 → 5.2');
    expect(text).toContain('震源の深さ: 50km → 60km');
    expect(text).toContain('震度: 4 → 5弱');
  });

  it('formats warn areas', () => {
    const text = generateEarthquakeMessage(
      {
        ...quake,
        WarnArea: [
          {
            Chiiki: '千葉県北西部',
            Shindo1: '5-',
            Shindo2: '4',
            Time: '2026-01-01T00:00:00+09:00',
            Type: '予想',
            Arrive: '未到達',
          },
        ],
      },
      true
    );
    expect(text).toContain('千葉県北西部: 震度4～5弱 (予想・未到達)');
  });

  it('notes when warning areas are excerpted', () => {
    const warnArea = {
      Chiiki: '千葉県北西部',
      Shindo1: '5-',
      Shindo2: '4',
      Time: '2026-01-01T00:00:00+09:00',
      Type: '予想',
      Arrive: '未到達',
    };
    const text = generateEarthquakeMessage(
      { ...quake, WarnArea: Array.from({ length: 6 }, () => warnArea) },
      true
    );
    expect(text).toContain('他1地域...');
    expect(text).toContain(
      '（一部抜粋。全対象地域・全文は気象庁の公式情報を確認してください）'
    );
  });

  it('uses high-contrast text for JMA intensity badges', () => {
    expect(formatIntensityBadge('5+')).toBe(
      '$[bg.color=ff9900 $[fg.color=000000 **震度5強**]]'
    );
    expect(formatIntensityBadge('3')).toBe(
      '$[bg.color=0041ff $[fg.color=ffffff **震度3**]]'
    );
    expect(formatIntensityBadge('7')).toBe(
      '$[bg.color=b40068 $[fg.color=ffffff **震度7**]]'
    );
  });

  it('formats tsunami areas with height details', () => {
    expect(
      formatTsunamiArea({
        name: '相模湾',
        grade: 'MajorWarning',
        immediate: true,
        firstHeight: { condition: '到達中' },
        maxHeight: { value: 3 },
      })
    ).toBe('相模湾 (大津波警報) 直ちに津波来襲と予測 / 到達中 / 予想高さ: 3m');
  });

  it('labels ambiguous domestic tsunami warnings without overstating them', () => {
    const text = generateP2PQuakeEarthquakeInfoMessage({
      id: 'p2p-1',
      code: 551,
      time: '2026/11/29 18:10:00',
      issue: {
        source: '気象庁',
        time: '2026/11/29 18:11:00',
        type: 'DetailScale',
      },
      earthquake: {
        time: '2026/11/29 18:10:00',
        maxScale: 40,
        domesticTsunami: 'Warning',
        hypocenter: {
          name: '紀伊水道',
          depth: 50,
          latitude: 33.9,
          longitude: 135,
          magnitude: 3.4,
        },
      },
      points: [],
    });

    expect(text).toContain('**津波** 津波予報（種類不明）');
    expect(text).not.toContain('**津波** 津波警報');
    expect(text).toContain(
      '出典：気象庁（P2P地震情報経由・加工して表示 / 非公式Bot）'
    );
  });

  it('formats Wolfx tsunami information with level badges and waves', () => {
    const text = generateWolfxTsunamiMessage({
      status: 'active',
      trusted: true,
      validUntil: '2026-11-29T10:00:00.000Z',
      report: {
        id: 'report-1',
        product: 'VTSE41',
        time: '2026-11-29T09:00:00.000Z',
        status: 'issued',
        issuedAt: '2026-11-29T09:01:00.000Z',
        title: '津波警報・津波予報',
        eventIds: ['20261129175203'],
      },
      areas: [
        {
          name: '沖縄本島地方',
          level: 'warning',
          firstWave: { time: '2026-11-29T10:00:00.000Z' },
          maxWave: { height: 3, text: '３ｍ' },
        },
        {
          name: '奄美群島・トカラ列島',
          level: 'advisory',
          firstWave: { condition: '津波到達中と推測' },
          maxWave: { height: 1, text: '１ｍ' },
        },
      ],
      comments: { warning: 'ただちに避難してください。' },
    });

    expect(text).toContain('**🌊 津波警報・津波予報**');
    expect(text).toContain(
      '$[bg.color=ff2800 $[fg.color=000000 **津波警報**]]'
    );
    expect(text).toContain(
      '沖縄本島地方: 予想高さ ３ｍ / 第1波 2026/11/29 19:00:00頃'
    );
    expect(text).toContain(
      '奄美群島・トカラ列島: 予想高さ １ｍ / 津波到達中と推測'
    );
    expect(text).toContain('ただちに避難してください。');
    expect(text).toContain(
      '出典：気象庁（Wolfx API経由・加工して表示 / 非公式Bot）'
    );
  });

  it('formats confirmed earthquake information', () => {
    const text = generateEarthquakeInfoMessage({
      Title: '震源・震度情報',
      EventID: '20261129175203',
      time: '2026/11/29 17:52',
      time_full: '2026/11/29 17:52:00',
      location: '熊本県天草・芦北地方',
      magnitude: '2.7',
      shindo: '5-',
      depth: '10km',
      latitude: '32.3',
      longitude: '130.5',
      info: 'この地震による津波の心配はありません。',
    });

    expect(text).toContain('【地震情報】震源・震度情報');
    expect(text).toContain('**発生時刻** 2026/11/29 17:52:00 JST');
    expect(text).toContain(
      '**最大震度** $[bg.color=ffe600 $[fg.color=000000 **震度5弱**]]'
    );
    expect(text).toContain('熊本県天草・芦北地方');
    expect(text).toContain(
      '出典：気象庁（Wolfx API経由・加工して表示 / 非公式Bot）'
    );
  });
});
