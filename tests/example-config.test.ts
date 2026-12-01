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

  it('is a config v2 document with canonical grouped sections', () => {
    expect(example.configVersion).toBe(2);
    expect(example.core.host).toMatch(/^https?:\/\//);
    expect(typeof example.core.token).toBe('string');
    expect(example.features.noting).toBe(true);
    expect(example.features.keyword).toBe(true);
    expect(example.features.chart).toBe(true);
    expect(example.core.memoryDir).toBe('data');
    expect(example.weather.autoNoteHour).toBe(7);
  });

  it('keeps userAgent under core', () => {
    expect(example.core.userAgent).toEqual({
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
    expect(example.llm.provider).toBe('gemini');
    expect(example.llm.openai.model).toBe('gpt-4');
    expect(example.llm.gemini.model).toBe('gemini-2.5-flash');
    expect(example.llm.budget.maxCallsPerDay).toBe(1000);
  });

  it('uses integrations for external services', () => {
    expect(example.integrations.imagen.enabled).toBe(true);
    expect(example.integrations.veo.enabled).toBe(true);
    expect(example.integrations.jina.search.maxResults).toBe(5);
    expect(example.integrations.exa.search.maxResults).toBe(5);
    expect(example.jina).toBeUndefined();
    expect(example.exa).toBeUndefined();
    expect(example.imagen).toBeUndefined();
    expect(example.veo).toBeUndefined();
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
