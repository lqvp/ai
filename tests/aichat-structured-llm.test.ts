import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';
import {
  callStructuredJson,
  extractJsonObject,
  extractOpenaiContentText,
  stripThinkingTags,
} from '../src/modules/aichat/structured-llm.js';

let server: Server;
let baseUrl = '';
let nextResponse: unknown = {};
let failNextRequest = false;
let memoryDir = '';
let lastRequest: {
  url: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown> | null;
} | null = null;

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      let body: Record<string, unknown> | null = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        body = null;
      }
      lastRequest = {
        url: req.url ?? '',
        headers: req.headers,
        body,
      };
      const status = failNextRequest ? 400 : 200;
      failNextRequest = false;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(nextResponse));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  memoryDir = mkdtempSync(join(tmpdir(), 'ai-structured-llm-'));
  initConfig(resolveTestConfig({ host: baseUrl, i: 'token', memoryDir }));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(memoryDir, { recursive: true, force: true });
});

describe('stripThinkingTags & extractJsonObject', () => {
  it('normalizes OpenAI content arrays into text', () => {
    expect(
      extractOpenaiContentText([
        { type: 'text', text: '{"ok":' },
        { type: 'output_text', text: 'true}' },
        { type: 'image_url', image_url: { url: 'ignored' } },
      ])
    ).toBe('{"ok":true}');
    expect(extractOpenaiContentText('plain')).toBe('plain');
    expect(extractOpenaiContentText(null)).toBe('');
  });
  it('strips matched <think>, orphan closing </think>, and unclosed <think>', () => {
    expect(stripThinkingTags('<think>secret</think>{"ok":true}')).toBe(
      '{"ok":true}'
    );
    expect(stripThinkingTags('preface thoughts\n</think>\n{"ok":true}')).toBe(
      '{"ok":true}'
    );
    expect(
      stripThinkingTags('<think>truncated before finish {"ok":true}')
    ).toBe('');
  });

  it('extracts JSON from markdown fences, prose + braces, and repairs trailing commas', () => {
    const fenced = '```json\n{"text": "code: ```ts```", "n": 1,}\n```';
    expect(extractJsonObject(fenced)).toEqual({
      text: 'code: ```ts```',
      n: 1,
    });

    const noisy =
      '結果はこちらです。\n{"delta": 2, "note": "line1\nline2",}\n以上！';
    expect(extractJsonObject(noisy)).toEqual({
      delta: 2,
      note: 'line1\nline2',
    });

    expect(extractJsonObject('<think>{"a":1}')).toBeNull();
  });
});

describe('callStructuredJson', () => {
  it('calls OpenAI key-less without Authorization or response_format by default', async () => {
    nextResponse = {
      choices: [{ message: { content: 'thinking...</think>{"ok": true}' } }],
    };

    const res = await callStructuredJson<{ ok: boolean }>({
      openaiConfig: { baseUrl, model: 'local-glm' },
      system: 'sys',
      user: 'usr',
      maxTokens: 256,
      parse: (obj) => (typeof obj.ok === 'boolean' ? { ok: obj.ok } : null),
    });

    expect(res).toEqual({ ok: true });
    expect(lastRequest?.headers.authorization).toBeUndefined();
    expect(lastRequest?.body?.response_format).toBeUndefined();

    await callStructuredJson({
      openaiConfig: { baseUrl, model: 'local-glm', jsonMode: 'json_object' },
      system: 'sys',
      user: 'usr',
      maxTokens: 256,
      parse: (obj) => obj,
    });
    expect(lastRequest?.body?.response_format).toEqual({ type: 'json_object' });
  });

  it('sends multimodal content and retries text-only once when the vision request fails', async () => {
    nextResponse = {
      choices: [{ message: { content: '{"ok": true}' } }],
    };
    const userContent = [
      { type: 'text', text: '{"candidates":[]}' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,aGVsbG8=' },
      },
    ];

    const res = await callStructuredJson<{ ok: boolean }>({
      openaiConfig: { baseUrl, model: 'local-glm' },
      system: 'sys',
      user: '{"candidates":[]}',
      userContent,
      maxTokens: 256,
      parse: (obj) => (typeof obj.ok === 'boolean' ? { ok: obj.ok } : null),
    });

    expect(res).toEqual({ ok: true });
    const messages = lastRequest?.body?.messages as Array<{
      role: string;
      content: unknown;
    }>;
    expect(messages[1].content).toEqual(userContent);

    const usagePath = join(memoryDir, 'aichat-llm-usage.json');
    const callsBeforeFallback = (
      JSON.parse(readFileSync(usagePath, 'utf8')) as { calls: number }
    ).calls;

    failNextRequest = true;
    const fallbackRes = await callStructuredJson<{ ok: boolean }>({
      openaiConfig: { baseUrl, model: 'local-glm' },
      system: 'sys',
      user: '{"candidates":[]}',
      userContent,
      maxTokens: 256,
      parse: (obj) => (typeof obj.ok === 'boolean' ? { ok: obj.ok } : null),
    });

    expect(fallbackRes).toEqual({ ok: true });
    const fallbackMessages = lastRequest?.body?.messages as Array<{
      role: string;
      content: unknown;
    }>;
    expect(fallbackMessages[1].content).toBe('{"candidates":[]}');
    const callsAfterFallback = (
      JSON.parse(readFileSync(usagePath, 'utf8')) as { calls: number }
    ).calls;
    expect(callsAfterFallback - callsBeforeFallback).toBe(2);
  });

  it('counts malformed fallback JSON as one structured failure', async () => {
    nextResponse = {
      choices: [{ message: { content: 'not-json-at-all' } }],
    };
    const userContent = [
      { type: 'text', text: '{"candidates":[]}' },
      {
        type: 'image_url',
        image_url: { url: 'data:image/png;base64,aGVsbG8=' },
      },
    ];
    const usagePath = join(memoryDir, 'aichat-llm-usage.json');
    const before = JSON.parse(readFileSync(usagePath, 'utf8')) as {
      structuredConsecutiveErrors: number;
    };

    failNextRequest = true;
    const res = await callStructuredJson<{ ok: boolean }>({
      openaiConfig: { baseUrl, model: 'local-glm' },
      system: 'sys',
      user: '{"candidates":[]}',
      userContent,
      maxTokens: 256,
      parse: (obj) => (typeof obj.ok === 'boolean' ? { ok: obj.ok } : null),
    });

    expect(res).toBeNull();
    const after = JSON.parse(readFileSync(usagePath, 'utf8')) as {
      structuredConsecutiveErrors: number;
    };
    expect(
      after.structuredConsecutiveErrors - before.structuredConsecutiveErrors
    ).toBe(1);
  });

  it('parses OpenAI-compatible content arrays from structured responses', async () => {
    nextResponse = {
      choices: [
        {
          message: {
            content: [
              { type: 'text', text: '{"ok":' },
              { type: 'output_text', text: 'true}' },
            ],
          },
        },
      ],
    };

    const res = await callStructuredJson<{ ok: boolean }>({
      openaiConfig: { baseUrl, model: 'local-glm' },
      system: 'sys',
      user: 'usr',
      maxTokens: 256,
      parse: (obj) => (typeof obj.ok === 'boolean' ? { ok: obj.ok } : null),
    });

    expect(res).toEqual({ ok: true });
  });

  it('counts malformed structured JSON as an LLM failure outcome', async () => {
    nextResponse = {
      choices: [{ message: { content: 'not-json-at-all' } }],
    };

    const res = await callStructuredJson<{ ok: boolean }>({
      openaiConfig: { baseUrl, model: 'local-glm' },
      system: 'sys',
      user: 'usr',
      maxTokens: 256,
      parse: (obj) => (typeof obj.ok === 'boolean' ? { ok: obj.ok } : null),
    });

    expect(res).toBeNull();
    const usage = JSON.parse(
      readFileSync(join(memoryDir, 'aichat-llm-usage.json'), 'utf8')
    ) as {
      consecutiveErrors: number;
      structuredConsecutiveErrors: number;
    };
    expect(usage.structuredConsecutiveErrors).toBe(1);
    expect(usage.consecutiveErrors).toBe(0);
  });
});
