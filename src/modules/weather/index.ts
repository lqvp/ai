import {
  isFullOrchestratorMode,
  isOrchestratorEnabled,
} from '@/capabilities/mode.js';
import type { ModuleCapability } from '@/capabilities/types.js';
import config from '@/config/index.js';
import { bindThis } from '@/decorators.js';
import type Message from '@/message.js';
import Module from '@/module.js';
import serifs from '@/serifs.js';
import { msUntilNextHour } from '@/services/clock.js';
import { WeatherApi } from './api.js';
import { formatWeatherToMfm } from './format.js';
import type { GeocodingResult, WeatherForecast } from './types.js';

const DAILY_INTERVAL_MS = 24 * 60 * 60 * 1000; // 24 hours

function defaultWeatherPlace(): string {
  return config.weather?.place ?? '東京都';
}

function defaultAutoNoteHour(): number {
  return config.weather?.postHour ?? 7;
}

export function normalizeDateLabel(dayInput?: string): string {
  if (!dayInput) return '今日';
  if (['明日', 'あした'].includes(dayInput)) return '明日';
  if (['明後日', 'あさって'].includes(dayInput)) return '明後日';
  return '今日';
}

const CANONICAL_WEATHER_COMMAND_PATTERN =
  /^(?:天気予報|天気|てんき)(?:[\s　]+(今日|明日|明後日|あした|あさって))?(?:[\s　]+([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}a-zA-Z0-9]+))?$/u;

export function parseCanonicalWeatherCommand(
  text: string
): RegExpMatchArray | null {
  return text.trim().match(CANONICAL_WEATHER_COMMAND_PATTERN);
}

type WeatherLookup =
  | {
      status: 'ok';
      location: GeocodingResult;
      forecast: WeatherForecast;
    }
  | { status: 'not-found'; place: string }
  | { status: 'error' };

function formatRainSummary(forecast: WeatherForecast): string {
  if (!forecast.rain) return '降水確率データなし';
  const parts = [
    ['0-6時', forecast.rain.T00_06],
    ['6-12時', forecast.rain.T06_12],
    ['12-18時', forecast.rain.T12_18],
    ['18-24時', forecast.rain.T18_24],
  ] as const;
  return parts
    .map(([label, value]) => `${label}:${value == null ? '-' : `${value}%`}`)
    .join(', ');
}

export function summarizeForecast(
  locationName: string,
  forecast: WeatherForecast
): string {
  const max =
    forecast.tempMax == null ? '不明' : `${Math.round(forecast.tempMax)}℃`;
  const min =
    forecast.tempMin == null ? '不明' : `${Math.round(forecast.tempMin)}℃`;
  return `${locationName}の${forecast.dateLabel}の天気は${forecast.weather.description}です。最高気温${max}、最低気温${min}。降水確率は${formatRainSummary(forecast)}です。`;
}

export default class WeatherModule extends Module {
  public readonly name = 'weather';
  private readonly api = new WeatherApi((message) => this.log(message));

  public getModuleCapabilities(): ModuleCapability[] {
    return [
      {
        name: 'weather_get_forecast',
        moduleName: this.name,
        description:
          '指定地点の今日・明日・明後日の天気、気温、降水確率をOpen-Meteoから取得します。天気や気温を尋ねられたときだけ使ってください。地点省略時は設定済みの既定地点を使います。',
        examples: ['明日の高崎の天気を教えて', '東京の今日の天気は？'],
        parameters: {
          type: 'object',
          properties: {
            day: {
              type: 'string',
              enum: ['今日', '明日', '明後日'],
              description: '対象日。省略時は今日',
            },
            place: {
              type: 'string',
              minLength: 1,
              maxLength: 100,
              description: '日本国内の地点名。省略時はbot設定の既定地点',
            },
          },
          required: [],
        },
        risk: 'read',
        execute: async (args) => {
          const day = normalizeDateLabel(
            typeof args.day === 'string' ? args.day : undefined
          );
          const place =
            typeof args.place === 'string' && args.place.trim() !== ''
              ? args.place.trim()
              : defaultWeatherPlace();
          const lookup = await this.lookupWeather(place, day);
          if (lookup.status === 'not-found') {
            return {
              status: 'error',
              summary: `地点「${place}」が見つかりませんでした。`,
              data: { place },
            };
          }
          if (lookup.status === 'error') {
            return {
              status: 'error',
              summary: '天気予報の取得に失敗しました。',
              data: { place, day },
            };
          }
          return {
            status: 'ok',
            summary: summarizeForecast(lookup.location.name, lookup.forecast),
            attributions: [
              '[Weather data by Open-Meteo.com](https://open-meteo.com/)',
            ],
            data: {
              location: lookup.location.name,
              date: lookup.forecast.date,
              dateLabel: lookup.forecast.dateLabel,
              weather: lookup.forecast.weather.description,
              weatherEmoji: lookup.forecast.weather.emoji,
              tempMax: lookup.forecast.tempMax,
              tempMin: lookup.forecast.tempMin,
              rain: lookup.forecast.rain,
              source: 'Open-Meteo',
            },
          };
        },
      },
    ];
  }

  @bindThis
  public install() {
    this.scheduleWeatherAutoNote();

    return {
      mentionHook: this.mentionHook,
    };
  }

  private scheduleWeatherAutoNote(): void {
    // 実行環境の TZ に依存しないよう、Asia/Tokyo の現在時刻から
    // 次回 HH:00 までの差分を計算する。
    const msUntilNext = msUntilNextHour(defaultAutoNoteHour());

    this.later(msUntilNext, () => {
      void this.postWeatherNoteForAuto(defaultWeatherPlace());
      this.every(DAILY_INTERVAL_MS, () =>
        this.postWeatherNoteForAuto(defaultWeatherPlace())
      );
    });
  }

  private async postWeatherNoteForAuto(place: string): Promise<void> {
    try {
      const location = await this.api.searchLocation(place);
      if (!location) {
        this.log(`Location not found for auto-note: ${place}`);
        return;
      }

      const forecasts = await this.api.fetchDailyForecasts(
        location.latitude,
        location.longitude
      );
      if (forecasts.length === 0) {
        this.log(`No forecast data for auto-note: ${place}`);
        return;
      }

      const today = forecasts[0];
      const text = formatWeatherToMfm(
        location.name,
        today,
        serifs.weather.autoNote[today.weather.serifKey]
      );
      await this.ai.post({ text });
    } catch (e) {
      this.log(`Error in postWeatherNoteForAuto: ${String(e)}`);
    }
  }

  private async lookupWeather(
    place: string,
    dateLabel: string
  ): Promise<WeatherLookup> {
    let location: GeocodingResult | null;
    try {
      location = await this.api.searchLocation(place);
    } catch (e) {
      this.log(`Failed to search location ${place}: ${String(e)}`);
      return { status: 'error' };
    }
    if (!location) return { status: 'not-found', place };

    const forecasts = await this.api.fetchDailyForecasts(
      location.latitude,
      location.longitude
    );
    const forecast = forecasts.find((f) => f.dateLabel === dateLabel);
    if (forecasts.length === 0 || !forecast) return { status: 'error' };
    return { status: 'ok', location, forecast };
  }

  @bindThis
  private async mentionHook(msg: Message) {
    if (isFullOrchestratorMode()) return false;
    if (!msg.text) return false;

    const match = isOrchestratorEnabled()
      ? parseCanonicalWeatherCommand(msg.extractedText)
      : msg.text.match(
          /(?:天気予報|天気|てんき)[\s　]*(今日|明日|明後日|あした|あさって)?[\s　]*([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}a-zA-Z0-9]+)?/u
        );
    if (!match) return false;

    const dateLabel = normalizeDateLabel(match[1]?.trim());
    const place = match[2]?.trim() || defaultWeatherPlace();
    const lookup = await this.lookupWeather(place, dateLabel);

    if (lookup.status === 'not-found') {
      await msg.reply(serifs.weather.notFound(place));
      return { reaction: '❌' };
    }
    if (lookup.status === 'error') {
      await msg.reply(serifs.weather.fetchError);
      return { reaction: '❌' };
    }

    const text = formatWeatherToMfm(lookup.location.name, lookup.forecast, '');
    await msg.reply(text);
    return { reaction: lookup.forecast.weather.emoji };
  }
}
