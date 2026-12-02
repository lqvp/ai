import { readFileSync } from 'node:fs';
import * as TOML from '@iarna/toml';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config/schema.js';

const example = TOML.parse(
  readFileSync(new URL('../example.config.toml', import.meta.url), 'utf8')
) as Record<string, any>;

describe('example.config.toml', () => {
  it('passes resolveConfig schema validation as-is', () => {
    expect(() => resolveConfig(example)).not.toThrow();
  });

  it('uses canonical grouped sections without a version key', () => {
    expect(example.configVersion).toBeUndefined();
    expect(example.server.host).toMatch(/^https?:\/\//);
    expect(typeof example.bot.token).toBe('string');
    expect(example.features.noting).toBe(true);
    expect(example.features.keyword).toBe(true);
    expect(example.features.chart).toBe(true);
    expect(example.bot.memoryDir).toBe('data');
    expect(example.weather.postHour).toBe(7);
  });

  it('keeps userAgent under bot', () => {
    expect(example.bot.userAgent).toEqual({
      http: expect.any(String),
      websocket: expect.any(String),
    });
    expect(example.userAgent).toBeUndefined();
    expect(example.http).toBeUndefined();
    expect(example.websocket).toBeUndefined();
  });

  it('uses aichat-owned feature and tool sections', () => {
    expect(example.aichat.autoNote.enabled).toBe(false);
    expect(example.aichat.randomTalk.enabled).toBe(false);
    expect(example.aichat.chat.enabled).toBe(true);
    expect(example.aichat.wander.enabled).toBe(true);
    expect(example.aichat.tools.maxRounds).toBe(6);
    expect(example.aichat.tools.misskey.enabled).toBe(true);
    expect(example.aichat.episodeMemory).toBeUndefined();
  });

  it('uses llm-owned provider and budget sections', () => {
    expect(example.llm.openai.model).toBe('gpt-4');
    expect(example.llm.gemini).toBeUndefined();
    expect(example.llm.provider).toBeUndefined();
    expect(example.llm.budget.maxCallsPerDay).toBe(1000);
  });

  it('uses integrations for external services', () => {
    expect(example.integrations.exa.read.enabled).toBe(true);
    expect(example.integrations.exa.read.maxCharacters).toBe(4000);
    expect(example.integrations.exa.search.maxResults).toBe(5);
    expect(example.integrations.kagi.enabled).toBe(false);
    expect(example.integrations.kagi.search.maxResults).toBe(5);
    expect(example.integrations.kagi.fastgpt.enabled).toBe(false);
    expect(example.integrations.kagi.summarizer.enabled).toBe(false);
    expect(example.integrations.jina).toBeUndefined();
    expect(example.exa).toBeUndefined();
    expect(example.kagi).toBeUndefined();
  });

  it('configures kiatsu with Open-Meteo coordinates instead of a location code', () => {
    expect(example.kiatsu.enabled).toBe(true);
    expect(example.kiatsu.latitude).toBe(36.3219);
    expect(example.kiatsu.longitude).toBe(139.0033);
    expect(example.kiatsu.locationName).toBe('高崎市');
    expect(example.kiatsu.alertThresholdHpa).toBe(-2);
    expect(example.kiatsu.hysteresisHpa).toBe(0.5);
    expect(example.kiatsu.maxPostsPerDay).toBe(1);
    expect(example.kiatsu.locationCode).toBeUndefined();
    expect(example.kiatsu.postIntervalMs).toBeUndefined();
    expect(example.kiatsu.minPostLevel).toBeUndefined();
  });
});
