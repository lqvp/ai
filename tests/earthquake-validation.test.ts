import { describe, expect, it, vi } from 'vitest';
import type {
  WolfxEarthquakeData,
  WolfxEarthquakeListEntry,
} from '../src/modules/earthquake_warning/types.js';
import {
  extractEarthquakeListEntries,
  shouldReportEarthquake,
  shouldReportEarthquakeInfo,
  validateEarthquakeData,
  validateTsunamiData,
} from '../src/modules/earthquake_warning/validation.js';

const earthquake = (
  overrides: Partial<WolfxEarthquakeData> = {}
): WolfxEarthquakeData =>
  ({
    type: 'earthquake',
    EventID: '20261022',
    Serial: 1,
    AnnouncedTime: '2026/10/22 12:00:00',
    Hypocenter: '茨城県南部',
    Latitude: 36.0,
    Longitude: 140.0,
    Magunitude: 5.0,
    Depth: 50,
    MaxIntensity: '4',
    ...overrides,
  }) as WolfxEarthquakeData;

describe('validateEarthquakeData', () => {
  it('accepts a complete payload', () => {
    expect(validateEarthquakeData(earthquake())).toBe(true);
  });

  it('rejects missing fields and wrong types', () => {
    const log = vi.fn();
    expect(validateEarthquakeData({}, log)).toBe(false);
    expect(log).toHaveBeenCalled();

    expect(validateEarthquakeData(earthquake({ MaxIntensity: 4 as any }))).toBe(
      false
    );
    expect(validateEarthquakeData(earthquake({ Latitude: 'abc' as any }))).toBe(
      false
    );
    expect(
      validateEarthquakeData(
        earthquake({ Magnitude: undefined, Magunitude: undefined })
      )
    ).toBe(false);
  });

  it('accepts the recommended Magnitude field without legacy Magunitude', () => {
    expect(
      validateEarthquakeData(
        earthquake({ Magnitude: 5.1, Magunitude: undefined })
      )
    ).toBe(true);
    expect(
      shouldReportEarthquake(
        earthquake({
          MaxIntensity: '3',
          Magnitude: 5.0,
          Magunitude: undefined,
        }),
        { minIntensity: 3, minMagnitudeForWeak: 4.5 }
      )
    ).toBe(true);
  });
});

describe('validateTsunamiData', () => {
  it('accepts the expected shape and rejects others', () => {
    const valid = {
      id: 't1',
      code: 552,
      time: '2026/10/22 12:00:00',
      cancelled: false,
      issue: { time: '2026/10/22 12:00:00', type: '津波注意報' },
      areas: [],
    };
    expect(validateTsunamiData(valid)).toBe(true);
    expect(validateTsunamiData({ ...valid, code: 551 })).toBe(false);
    expect(validateTsunamiData({ ...valid, issue: null })).toBe(false);
    expect(validateTsunamiData(null)).toBe(false);
  });
});

describe('shouldReportEarthquake', () => {
  const threshold = { minIntensity: 3, minMagnitudeForWeak: 4.5 };

  it('ignores quakes below the intensity threshold', () => {
    expect(
      shouldReportEarthquake(earthquake({ MaxIntensity: '2' }), threshold)
    ).toBe(false);
  });

  it('requires a magnitude for weak (under 4) quakes', () => {
    expect(
      shouldReportEarthquake(
        earthquake({ MaxIntensity: '3', Magunitude: 4.0 }),
        threshold
      )
    ).toBe(false);
    expect(
      shouldReportEarthquake(
        earthquake({ MaxIntensity: '3', Magunitude: 5.0 }),
        threshold
      )
    ).toBe(true);
  });

  it('reports intensity 4+ regardless of magnitude', () => {
    expect(
      shouldReportEarthquake(
        earthquake({ MaxIntensity: '4', Magunitude: 3.0 }),
        threshold
      )
    ).toBe(true);
  });
});

const earthquakeInfoEntry = (
  overrides: Partial<WolfxEarthquakeListEntry> = {}
): WolfxEarthquakeListEntry => ({
  Title: '震源・震度情報',
  EventID: '20261129175203',
  time: '2026/11/29 17:52',
  time_full: '2026/11/29 17:52:00',
  location: '熊本県天草・芦北地方',
  magnitude: '3.0',
  shindo: '3',
  depth: '10km',
  latitude: '32.3',
  longitude: '130.5',
  info: 'この地震による津波の心配はありません。',
  ...overrides,
});

describe('earthquake information list', () => {
  it('extracts valid entries in No order and skips malformed slots', () => {
    const entries = extractEarthquakeListEntries({
      type: 'jma_eqlist',
      No2: earthquakeInfoEntry({ EventID: 'second' }),
      No1: earthquakeInfoEntry({ EventID: 'first' }),
      No3: { EventID: 'broken' },
    });

    expect(entries.map((entry) => entry.EventID)).toEqual(['first', 'second']);
  });

  it('applies intensity and magnitude thresholds to standalone reports', () => {
    const threshold = { minIntensity: 3, minMagnitudeForWeak: 4.0 };
    expect(shouldReportEarthquakeInfo(earthquakeInfoEntry(), threshold)).toBe(
      false
    );
    expect(
      shouldReportEarthquakeInfo(
        earthquakeInfoEntry({ magnitude: '4.2' }),
        threshold
      )
    ).toBe(true);
    expect(
      shouldReportEarthquakeInfo(
        earthquakeInfoEntry({ shindo: '4', magnitude: '2.0' }),
        threshold
      )
    ).toBe(true);
  });
});
