import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { initConfig } from '../src/config/index.js';
import { genTextByOpenaiDetailed } from '../src/modules/aichat/providers/openai.js';
import { resolveTestConfig } from './test-config.js';

let server: Server;
let baseUrl = '';
let memoryDir = '';
let openaiResponseMessages: Array<Record<string, unknown>> = [];
let openaiRequestBodies: Array<Record<string, unknown>> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      openaiRequestBodies.push(
        JSON.parse(Buffer.concat(chunks).toString('utf8'))
      );
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          choices: [{ message: openaiResponseMessages.shift() }],
        })
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
  memoryDir = mkdtempSync(join(tmpdir(), 'ai-openai-tool-loop-'));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(memoryDir, { recursive: true, force: true });
});

it('allows retrying failed cache reads but stops stagnant research at the soft round limit', async () => {
  initConfig(
    resolveTestConfig({
      host: baseUrl,
      i: 'token',
      memoryDir,
      aiProvider: {
        provider: 'openai',
        openai: { baseUrl, model: 'test-model' },
      },
      aichat: { tools: { maxRounds: 2 } },
      exa: { enabled: true, apiKey: 'exa-key' },
    })
  );
  const sourceReadCall = {
    id: 'call_source_read',
    type: 'function',
    function: {
      name: 'web_source_read',
      arguments: '{"sourceId":"S404"}',
    },
  };
  openaiResponseMessages = [
    { content: '', tool_calls: [sourceReadCall] },
    { content: '', tool_calls: [sourceReadCall] },
    { content: '調査を打ち切って回答します' },
  ];

  const res = await genTextByOpenaiDetailed(
    {
      question: '調べて',
      prompt: 'sys',
      api: baseUrl,
      key: '',
      fromMention: true,
      allowWebTools: true,
    },
    [],
    undefined,
    {
      log: () => {},
      isMasterUser: () => false,
      isYoutubeUrl: () => false,
      collectUrlInfo: async () => ({
        youtubeURLs: [],
        hasYoutubeUrl: false,
        fallbackUrlInfo: '',
      }),
      formatTimelineContext: () => '',
    }
  );

  expect(res).toEqual({
    text: '調査を打ち切って回答します',
    metadataSuffix: '',
  });
  expect(openaiRequestBodies).toHaveLength(3);
  const secondRequestMessages = openaiRequestBodies[1].messages as Array<
    Record<string, unknown>
  >;
  const firstToolMessage = secondRequestMessages.find(
    (message) => message.role === 'tool'
  );
  expect(String(firstToolMessage?.content)).toContain(
    'source "S404" is not available'
  );
  const finalRequest = openaiRequestBodies[2];
  expect(finalRequest.tool_choice).toBe('none');
  const finalMessages = JSON.stringify(finalRequest.messages);
  expect(finalMessages).not.toContain('同一引数のツール呼び出しは実行済みです');
  expect(
    finalMessages.match(/source \\\"S404\\\" is not available/g)
  ).toHaveLength(2);
  expect(finalMessages).toContain('新しい情報が得られていません');
});
