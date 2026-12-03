import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initConfig } from '../src/config/index.js';
import { resolveTestConfig } from './test-config.js';
import {
  exposeMcpToolName,
  McpClientManager,
  sanitizeMcpInputSchema,
} from '../src/modules/aichat/mcp-tools.js';

const fakeServerSource = `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin, terminal: false });
function send(message) { process.stdout.write(JSON.stringify(message) + '\\n'); }
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === 'server/discover') {
    send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
    return;
  }
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1.0.0' } } });
    return;
  }
  if (msg.method === 'tools/list') {
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: [
      { name: 'echo', description: 'Echo text' + (process.env.MCP_CONFIG_REF_VALUE ? ' ' + process.env.MCP_CONFIG_REF_VALUE : ''), inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      { name: 'echoAdmin', description: 'Admin echo', inputSchema: { type: 'object', properties: {} } },
      { name: 'hidden', description: 'Hidden', inputSchema: { type: 'object', properties: {} } },
      { name: 'protocolError', description: 'Protocol error', inputSchema: { type: 'object', properties: {} } }
    ] } });
    return;
  }
  if (msg.method === 'tools/call') {
    if (msg.params?.name === 'protocolError') {
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32602, message: 'invalid params' } });
      return;
    }
    send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: msg.params?.name + ':' + (msg.params?.arguments?.text ?? 'ok') }], isError: false } });
    return;
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } });
});
`;

let tempDir = '';
let serverPath = '';
let managers: McpClientManager[] = [];

function createManager(
  serverConfig: Record<string, unknown>,
  serverName = 'fake'
): McpClientManager {
  const manager = new McpClientManager(
    {
      [serverName]: {
        command: process.execPath,
        args: [serverPath],
        timeoutMs: 5000,
        ...serverConfig,
      },
    },
    { log: () => {}, clientName: 'test-client', clientVersion: '1.0.0' }
  );
  managers.push(manager);
  return manager;
}

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), 'ai-mcp-tools-'));
  serverPath = join(tempDir, 'fake-server.mjs');
  writeFileSync(serverPath, fakeServerSource);
  managers = [];
});

afterEach(async () => {
  await Promise.all(managers.map((manager) => manager.close()));
  rmSync(tempDir, { recursive: true, force: true });
});

describe('MCP tool name and schema adaptation', () => {
  it('uses mcp__server__tool names and keeps long names within the OpenAI limit', () => {
    expect(exposeMcpToolName('fake-server', 'echo')).toBe(
      'mcp__fake-server__echo'
    );
    const long = exposeMcpToolName(
      'very-long-server-name-that-keeps-going',
      `tool-${'x'.repeat(100)}`
    );
    expect(long.startsWith('mcp__')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(64);
  });

  it('keeps object schemas and strips MCP-private annotations', () => {
    expect(
      sanitizeMcpInputSchema({
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        'x-mcp-header': 'secret',
        properties: {
          query: {
            type: 'string',
            'x-internal': true,
            description: 'query',
          },
          'x-user-id': {
            type: 'string',
            description: 'user id',
          },
        },
        required: ['query', 'x-user-id'],
      })
    ).toEqual({
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'query',
        },
        'x-user-id': {
          type: 'string',
          description: 'user id',
        },
      },
      required: ['query', 'x-user-id'],
    });
    expect(sanitizeMcpInputSchema({ type: 'string' })).toEqual({
      type: 'object',
      properties: {},
    });
  });
});

describe('McpClientManager', () => {
  it('discovers stdio server tools and executes a call', async () => {
    const manager = createManager({ allowTools: ['echo'] });
    const runtime = await manager.createRuntime({ isMaster: true });

    expect(runtime.getServerNames()).toEqual(['fake']);
    expect(runtime.getToolSpecs().map((tool) => tool.function.name)).toEqual([
      'mcp__fake__echo',
    ]);
    expect(runtime.getToolSpecs()[0].function.parameters).toEqual({
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
    });

    const result = await runtime.execute({
      id: 'call1',
      type: 'function',
      function: {
        name: 'mcp__fake__echo',
        arguments: '{"text":"hello"}',
      },
    });
    expect(JSON.parse(result)).toEqual({
      status: 'ok',
      content: [{ type: 'text', text: 'echo:hello' }],
    });
  });

  it('keeps the shared connection after a server protocol error', async () => {
    const manager = createManager({ allowTools: ['echo', 'protocolError'] });
    const runtime = await manager.createRuntime({ isMaster: true });
    const makeCall = (name: string, id: string) => ({
      id,
      type: 'function' as const,
      function: { name, arguments: '{}' },
    });

    expect(
      await runtime.execute(makeCall('mcp__fake__protocolError', 'call1'))
    ).toContain('execution failed');
    const result = await runtime.execute(makeCall('mcp__fake__echo', 'call2'));
    expect(JSON.parse(result).status).toBe('ok');
  });

  it('deduplicates exposed tool names across servers', async () => {
    const serverConfig = {
      command: process.execPath,
      args: [serverPath],
      timeoutMs: 5000,
      allowTools: ['echo'],
    };
    const manager = new McpClientManager(
      {
        'fake.one': serverConfig,
        'fake one': serverConfig,
      },
      { log: () => {}, clientName: 'test-client', clientVersion: '1.0.0' }
    );
    managers.push(manager);

    const runtime = await manager.createRuntime({ isMaster: true });
    const names = runtime.getToolSpecs().map((tool) => tool.function.name);
    expect(names).toHaveLength(2);
    expect(new Set(names).size).toBe(2);
    expect(names[0]).toBe('mcp__fake_one__echo');
    expect(names[1]).toMatch(/^mcp__fake_one__echo__[0-9a-f]{10}$/);
  });

  it('applies tool allow and deny patterns using original MCP tool names', async () => {
    const manager = createManager({
      allowTools: ['echo*'],
      denyTools: ['echoAdmin'],
    });
    const runtime = await manager.createRuntime({ isMaster: true });
    expect(runtime.getToolSpecs().map((tool) => tool.function.name)).toEqual([
      'mcp__fake__echo',
    ]);
  });

  it('hides servers from non-master users and third-party contexts by default', async () => {
    const manager = createManager({});
    expect(
      (await manager.createRuntime({ isMaster: true })).getToolCount()
    ).toBeGreaterThan(0);
    expect(
      (await manager.createRuntime({ isMaster: false })).getToolCount()
    ).toBe(0);
    expect(
      (
        await manager.createRuntime({
          isMaster: true,
          hasThirdPartyContext: true,
        })
      ).getToolCount()
    ).toBe(0);
  });

  it('can explicitly allow non-master users and third-party contexts', async () => {
    const manager = createManager({
      allowNonMaster: true,
      allowInThirdPartyContext: true,
    });
    expect(
      (await manager.createRuntime({ isMaster: false })).getToolCount()
    ).toBeGreaterThan(0);
    expect(
      (
        await manager.createRuntime({
          isMaster: false,
          hasThirdPartyContext: true,
        })
      ).getToolCount()
    ).toBeGreaterThan(0);
  });

  it('times out an SSE server that never sends an endpoint event', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': open\n\n');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    const { port } = server.address() as AddressInfo;
    const manager = new McpClientManager(
      {
        sse: {
          url: `http://127.0.0.1:${port}/sse`,
          transport: 'sse',
          timeoutMs: 50,
        },
      },
      { log: () => {}, clientName: 'test-client', clientVersion: '1.0.0' }
    );
    managers.push(manager);

    const startedAt = Date.now();
    const runtime = await manager.createRuntime({ isMaster: true });
    expect(runtime.getToolCount()).toBe(0);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('resolves config references in stdio env values', async () => {
    initConfig(
      resolveTestConfig({ kagi: { apiKey: 'config-reference-secret' } })
    );
    const manager = createManager({
      allowTools: ['echo'],
      env: {
        MCP_CONFIG_REF_VALUE: '${config:integrations.kagi.apiKey}',
      },
    });
    const runtime = await manager.createRuntime({ isMaster: true });
    expect(runtime.getToolSpecs()[0]?.function.description).toContain(
      'config-reference-secret'
    );
  });

  it('resolves config references through hyphenated key segments', async () => {
    initConfig(
      resolveTestConfig({
        aichat: {
          tools: {
            mcpServers: {
              'shared-server': {
                command: process.execPath,
                env: { API_KEY: 'hyphenated-config-secret' },
              },
            },
          },
        },
      })
    );
    const manager = createManager({
      allowTools: ['echo'],
      env: {
        MCP_CONFIG_REF_VALUE:
          '${config:aichat.tools.mcpServers.shared-server.env.API_KEY}',
      },
    });
    const runtime = await manager.createRuntime({ isMaster: true });
    expect(runtime.getToolSpecs()[0]?.function.description).toContain(
      'hyphenated-config-secret'
    );
  });

  it('resolves env references nested inside config references', async () => {
    process.env.MCP_NESTED_TOKEN = 'nested-env-secret';
    try {
      initConfig(
        resolveTestConfig({
          kagi: { apiKey: '${env:MCP_NESTED_TOKEN}' },
        })
      );
      const manager = createManager({
        allowTools: ['echo'],
        env: {
          MCP_CONFIG_REF_VALUE: '${config:integrations.kagi.apiKey}',
        },
      });
      const runtime = await manager.createRuntime({ isMaster: true });
      expect(runtime.getToolSpecs()[0]?.function.description).toContain(
        'nested-env-secret'
      );
    } finally {
      delete process.env.MCP_NESTED_TOKEN;
    }
  });

  it('does not wait for a pending SSE connection during close', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(': open\n\n');
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve)
    );
    const { port } = server.address() as AddressInfo;
    const manager = new McpClientManager(
      {
        sse: {
          url: `http://127.0.0.1:${port}/sse`,
          transport: 'sse',
          timeoutMs: 10_000,
        },
      },
      { log: () => {}, clientName: 'test-client', clientVersion: '1.0.0' }
    );
    managers.push(manager);

    void manager.createRuntime({ isMaster: true });
    const startedAt = Date.now();
    await manager.close();
    expect(Date.now() - startedAt).toBeLessThan(1000);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('kills a stdio server that ignores stdin close and SIGTERM', async () => {
    const pidPath = join(tempDir, 'stubborn.pid');
    const script = [
      "process.on('SIGTERM', () => {});",
      'process.stdin.resume();',
      "require('fs').writeFileSync(process.argv[1], String(process.pid));",
      'setInterval(() => {}, 1000);',
    ].join('\n');
    const manager = createManager(
      { args: ['-e', script, pidPath], timeoutMs: 1000 },
      'stubborn'
    );

    void manager.createRuntime({ isMaster: true });
    await vi.waitFor(
      () => {
        expect(existsSync(pidPath)).toBe(true);
      },
      { timeout: 1000, interval: 20 }
    );
    const pid = Number(readFileSync(pidPath, 'utf8'));

    await manager.close();
    await vi.waitFor(
      () => {
        let alive = false;
        try {
          process.kill(pid, 0);
          alive = true;
        } catch {}
        expect(alive).toBe(false);
      },
      { timeout: 1000, interval: 20 }
    );
  }, 7000);

  it('enforces the per-turn call limit for each server', async () => {
    const manager = createManager({ allowTools: ['echo'], maxCallsPerTurn: 1 });
    const runtime = await manager.createRuntime({ isMaster: true });
    const call = {
      id: 'call1',
      type: 'function' as const,
      function: {
        name: 'mcp__fake__echo',
        arguments: '{"text":"hello"}',
      },
    };
    await runtime.execute(call);
    expect(await runtime.execute({ ...call, id: 'call2' })).toBe(
      'Error: MCP server "fake" call limit (1) reached for this turn.'
    );
  });
});
