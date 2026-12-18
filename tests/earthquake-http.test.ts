import { afterEach, describe, expect, it, vi, type Mock } from 'vitest';
import type Ai from '../src/ai.js';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';
import EarthquakeModule from '../src/modules/earthquake_warning/index.js';

vi.mock('got', () => ({ default: vi.fn() }));

import got from 'got';

function createModule() {
  initConfig(
    resolveTestConfig({
      host: 'https://example.com',
      i: 'test-token',
      userAgent: { http: 'earthquake-test-agent' },
      earthquakeWarning: { enabled: true },
    })
  );

  const doc = { module: 'earthquake_warning', data: {} };
  const mod = new EarthquakeModule();
  mod.init({
    post: vi.fn(),
    log: vi.fn(),
    repos: { moduleData: { ensure: () => doc, save: vi.fn() } },
  } as unknown as Ai);
  return mod as unknown as { fetchJmaXmlFeed(): Promise<string | null> };
}

describe('earthquake warning HTTP access', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('sends User-Agent, reuses feed validators, and keeps the cached feed on 304', async () => {
    const gotMock = vi.mocked(got) as unknown as Mock;
    gotMock.mockResolvedValueOnce({
      statusCode: 200,
      headers: {
        etag: '"feed-v1"',
        'last-modified': 'Sun, 29 Nov 2026 00:00:00 GMT',
      },
      body: '<feed />',
    });
    gotMock.mockResolvedValueOnce({
      statusCode: 304,
      headers: {},
      body: '',
    });

    const mod = createModule();
    await expect(mod.fetchJmaXmlFeed()).resolves.toBe('<feed />');
    await expect(mod.fetchJmaXmlFeed()).resolves.toBe('<feed />');

    expect(gotMock).toHaveBeenNthCalledWith(
      1,
      expect.any(String),
      expect.objectContaining({
        headers: { 'User-Agent': 'earthquake-test-agent' },
      })
    );
    expect(gotMock).toHaveBeenNthCalledWith(
      2,
      expect.any(String),
      expect.objectContaining({
        headers: {
          'User-Agent': 'earthquake-test-agent',
          'If-None-Match': '"feed-v1"',
          'If-Modified-Since': 'Sun, 29 Nov 2026 00:00:00 GMT',
        },
      })
    );
  });
});
