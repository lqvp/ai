import { createHash } from 'node:crypto';
import {
  Client,
  ProtocolError,
  SdkError,
  SdkErrorCode,
  SSEClientTransport,
  StreamableHTTPClientTransport,
  type CallToolResult,
  type Tool,
  type Transport,
} from '@modelcontextprotocol/client';
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from '@modelcontextprotocol/client/stdio';
import runtimeConfig from '@/config/index.js';
import type { McpServerConfig } from '@/config/schema.js';
import type {
  OpenaiFunctionParameters,
  OpenaiFunctionTool,
  OpenaiToolCall,
} from './types.js';

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_CALLS_PER_TURN = 4;
const DEFAULT_MAX_TOOLS_PER_SERVER = 50;
const DISCOVERY_TTL_MS = 5 * 60_000;
const CONNECT_FAILURE_RETRY_MS = 60_000;
const MAX_TOOL_RESULT_CHARS = 4000;
const MAX_DESCRIPTION_CHARS = 1000;
const OPENAI_TOOL_NAME_MAX_CHARS = 64;

export type McpToolRuntimePolicy = {
  isMaster: boolean;
  hasThirdPartyContext?: boolean;
};

export type McpToolRuntime = {
  getToolSpecs: () => OpenaiFunctionTool[];
  hasTool: (name: string) => boolean;
  execute: (call: OpenaiToolCall) => Promise<string>;
  getToolCount: () => number;
  getServerNames: () => string[];
};

export type McpToolRuntimeProvider = {
  createRuntime: (policy: McpToolRuntimePolicy) => Promise<McpToolRuntime>;
};

type ConnectedMcpTool = {
  serverName: string;
  originalName: string;
  exposedName: string;
  description?: string;
  inputSchema: unknown;
  timeoutMs: number;
  maxCallsPerTurn: number;
  client: Client;
};

type ConnectedMcpServer = {
  name: string;
  config: McpServerConfig;
  client: Client;
  tools: ConnectedMcpTool[];
  discoveredAt: number;
};

type McpClientManagerOptions = {
  log: (message: string) => void;
  clientName?: string;
  clientVersion?: string;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function truncate(value: string, maxChars: number): string {
  return value.length > maxChars
    ? `${value.slice(0, maxChars)}…[truncated]`
    : value;
}

function resolveConfigReference(path: string): string {
  try {
    let value: unknown = runtimeConfig;
    for (const part of path.split('.')) {
      if (!isObject(value)) return '';
      value = value[part];
    }
    return typeof value === 'string' ? value : '';
  } catch {
    return '';
  }
}

function resolveValueReferences(value: string): string {
  return value
    .replace(
      /\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g,
      (_match, name) => process.env[name] ?? ''
    )
    .replace(
      /\$\{config:([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\}/g,
      (_match, path) => resolveConfigReference(path)
    );
}

function resolveValueReferencesRecord(
  value: Record<string, string> | undefined
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value ?? {})) {
    out[key] = resolveValueReferences(entry);
  }
  return out;
}

function sanitizeComponent(value: string): string {
  const sanitized = value.replace(/[^A-Za-z0-9_-]/g, '_');
  return sanitized === '' ? 'tool' : sanitized;
}

function hashName(value: string, salt = ''): string {
  return createHash('sha256')
    .update(`${salt}:${value}`)
    .digest('hex')
    .slice(0, 10);
}

/**
 * OpenAI function calling の名前制約に合わせ、`mcp__server__tool` 形式へ写像する。
 * 64文字を超える場合は末尾へ短いハッシュを付けて決定的に縮める。
 */
export function exposeMcpToolName(
  serverName: string,
  toolName: string,
  isTaken: (candidate: string) => boolean = () => false
): string {
  const base = `mcp__${sanitizeComponent(serverName)}__${sanitizeComponent(toolName)}`;
  const makeCandidate = (salt: string): string => {
    if (base.length <= OPENAI_TOOL_NAME_MAX_CHARS && salt === '') return base;
    const hash = hashName(base, salt);
    const prefixLength = OPENAI_TOOL_NAME_MAX_CHARS - hash.length - 2;
    return `${base.slice(0, prefixLength)}__${hash}`;
  };

  let salt = '';
  let candidate = makeCandidate(salt);
  for (let index = 1; isTaken(candidate); index++) {
    salt = String(index);
    candidate = makeCandidate(salt);
  }
  return candidate;
}

function matchesToolPattern(pattern: string, toolName: string): boolean {
  if (pattern === '*') return true;
  if (pattern.endsWith('*')) {
    return toolName.startsWith(pattern.slice(0, -1));
  }
  return pattern === toolName;
}

function matchesAnyPattern(
  patterns: string[] | undefined,
  toolName: string
): boolean {
  return (patterns ?? []).some((pattern) =>
    matchesToolPattern(pattern, toolName)
  );
}

function shouldExposeTool(config: McpServerConfig, toolName: string): boolean {
  const allowed =
    config.allowTools == null || matchesAnyPattern(config.allowTools, toolName);
  const denied = matchesAnyPattern(config.denyTools, toolName);
  return allowed && !denied;
}

function uniquifyExposedToolNames(
  tools: ConnectedMcpTool[]
): ConnectedMcpTool[] {
  const usedNames = new Set<string>();
  return tools.map((tool) => {
    if (!usedNames.has(tool.exposedName)) {
      usedNames.add(tool.exposedName);
      return tool;
    }
    const exposedName = exposeMcpToolName(
      tool.serverName,
      tool.originalName,
      (name) => usedNames.has(name)
    );
    usedNames.add(exposedName);
    return { ...tool, exposedName };
  });
}

const SCHEMA_NAME_MAP_KEYS = new Set([
  'properties',
  'patternProperties',
  'dependentSchemas',
  '$defs',
  'definitions',
]);

function sanitizeSchemaNode(value: unknown, preserveKeys = false): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => sanitizeSchemaNode(entry));
  }
  if (!isObject(value)) return value;

  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    // `$schema` や MCP 独自の x-* hint はLLMプロバイダへ送らない。
    // ただし properties 等の中では x-* も引数名・schema名なので残す。
    if (!preserveKeys && (key === '$schema' || key.startsWith('x-'))) continue;
    out[key] = sanitizeSchemaNode(entry, SCHEMA_NAME_MAP_KEYS.has(key));
  }
  return out;
}

export function sanitizeMcpInputSchema(
  input: unknown
): OpenaiFunctionParameters {
  const sanitized = sanitizeSchemaNode(input);
  if (!isObject(sanitized) || sanitized.type !== 'object') {
    return { type: 'object', properties: {} };
  }

  const properties = isObject(sanitized.properties)
    ? (sanitized.properties as Record<string, unknown>)
    : {};
  const required = Array.isArray(sanitized.required)
    ? sanitized.required.filter(
        (entry): entry is string => typeof entry === 'string'
      )
    : undefined;

  return {
    ...sanitized,
    type: 'object',
    properties,
    ...(required != null ? { required } : {}),
  } as OpenaiFunctionParameters;
}

function buildToolDescription(serverName: string, tool: Tool): string {
  const original =
    typeof tool.description === 'string' && tool.description.trim() !== ''
      ? tool.description
      : typeof tool.title === 'string' && tool.title.trim() !== ''
        ? tool.title
        : '説明なし';
  return truncate(
    `MCP server "${serverName}" の tool "${tool.name}"。${original}`,
    MAX_DESCRIPTION_CHARS
  );
}

function parseObjectArguments(
  call: OpenaiToolCall,
  toolName: string
): Record<string, unknown> | string {
  try {
    const parsed = JSON.parse(call.function.arguments || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return `Error: ${toolName} requires a JSON object argument.`;
    }
    return parsed as Record<string, unknown>;
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return `Error: ${toolName} arguments JSON parse failed: ${detail}`;
  }
}

function contentBlockSummary(block: unknown): unknown {
  if (!isObject(block) || typeof block.type !== 'string')
    return '[unknown content]';
  if (block.type === 'text') {
    return {
      type: 'text',
      text: typeof block.text === 'string' ? block.text : '',
    };
  }
  if (block.type === 'image' || block.type === 'audio') {
    return {
      type: block.type,
      mimeType: typeof block.mimeType === 'string' ? block.mimeType : undefined,
      data: '[omitted]',
    };
  }
  if (block.type === 'resource_link') {
    return {
      type: 'resource_link',
      name: typeof block.name === 'string' ? block.name : undefined,
      uri: typeof block.uri === 'string' ? block.uri : undefined,
      description:
        typeof block.description === 'string' ? block.description : undefined,
    };
  }
  if (block.type === 'resource' && isObject(block.resource)) {
    const resource = block.resource;
    return {
      type: 'resource',
      uri: typeof resource.uri === 'string' ? resource.uri : undefined,
      mimeType:
        typeof resource.mimeType === 'string' ? resource.mimeType : undefined,
      ...(typeof resource.text === 'string' ? { text: resource.text } : {}),
      ...(typeof resource.blob === 'string' ? { blob: '[omitted]' } : {}),
    };
  }
  return { type: block.type };
}

function formatMcpToolResult(result: CallToolResult): string {
  const content = Array.isArray(result.content)
    ? result.content.map((block) => contentBlockSummary(block))
    : [];
  const payload: Record<string, unknown> = {
    status: result.isError === true ? 'error' : 'ok',
    content,
    ...(result.structuredContent !== undefined
      ? { structuredContent: result.structuredContent }
      : {}),
  };

  let serialized = JSON.stringify(payload);
  if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized;

  if (result.structuredContent !== undefined) {
    payload.structuredContent = '[omitted: tool result too large]';
    serialized = JSON.stringify(payload);
    if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized;
  }

  payload.content = content.map((block) => {
    if (isObject(block) && typeof block.text === 'string') {
      return { ...block, text: truncate(block.text, 1000) };
    }
    return block;
  });
  serialized = JSON.stringify(payload);
  if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized;

  payload.content = '[omitted: tool result too large]';
  delete payload.structuredContent;
  serialized = JSON.stringify(payload);
  if (serialized.length <= MAX_TOOL_RESULT_CHARS) return serialized;
  return JSON.stringify({
    status: result.isError === true ? 'error' : 'ok',
    content: '[omitted: tool result too large]',
  });
}

function serverAllowedForPolicy(
  config: McpServerConfig,
  policy: McpToolRuntimePolicy
): boolean {
  if (!policy.isMaster && config.allowNonMaster !== true) return false;
  if (
    policy.hasThirdPartyContext === true &&
    config.allowInThirdPartyContext !== true
  ) {
    return false;
  }
  return true;
}

async function settleWithTimeout(
  promise: Promise<unknown>,
  timeoutMs: number
): Promise<void> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise,
      new Promise<void>((resolve) => {
        timeout = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

class EmptyMcpToolRuntime implements McpToolRuntime {
  public getToolSpecs(): OpenaiFunctionTool[] {
    return [];
  }

  public hasTool(): boolean {
    return false;
  }

  public async execute(call: OpenaiToolCall): Promise<string> {
    return `Error: unknown tool "${call.function.name}".`;
  }

  public getToolCount(): number {
    return 0;
  }

  public getServerNames(): string[] {
    return [];
  }
}

function shouldInvalidateAfterCallError(err: unknown): boolean {
  if (err instanceof ProtocolError) return false;
  if (!(err instanceof SdkError)) return true;
  return ![
    SdkErrorCode.RequestTimeout,
    SdkErrorCode.InvalidResult,
    SdkErrorCode.UnsupportedResultType,
    SdkErrorCode.InputRequiredRoundsExceeded,
  ].includes(err.code);
}

class ConnectedMcpToolRuntime implements McpToolRuntime {
  private readonly toolsByExposedName = new Map<string, ConnectedMcpTool>();
  private readonly serverNames: string[];
  private readonly callsPerServer = new Map<string, number>();

  constructor(
    private readonly tools: ConnectedMcpTool[],
    private readonly invalidateServer: (serverName: string) => void,
    private readonly log: (message: string) => void
  ) {
    for (const tool of tools)
      this.toolsByExposedName.set(tool.exposedName, tool);
    this.serverNames = [...new Set(tools.map((tool) => tool.serverName))];
  }

  public getToolSpecs(): OpenaiFunctionTool[] {
    return this.tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.exposedName,
        description: tool.description,
        parameters: sanitizeMcpInputSchema(tool.inputSchema),
      },
    }));
  }

  public hasTool(name: string): boolean {
    return this.toolsByExposedName.has(name);
  }

  public getToolCount(): number {
    return this.tools.length;
  }

  public getServerNames(): string[] {
    return [...this.serverNames];
  }

  public async execute(call: OpenaiToolCall): Promise<string> {
    const tool = this.toolsByExposedName.get(call.function.name);
    if (!tool) return `Error: unknown tool "${call.function.name}".`;

    const args = parseObjectArguments(call, call.function.name);
    if (typeof args === 'string') return args;

    const callCount = this.callsPerServer.get(tool.serverName) ?? 0;
    if (callCount >= tool.maxCallsPerTurn) {
      return `Error: MCP server "${tool.serverName}" call limit (${tool.maxCallsPerTurn}) reached for this turn.`;
    }
    this.callsPerServer.set(tool.serverName, callCount + 1);

    try {
      const result = await tool.client.callTool(
        {
          name: tool.originalName,
          arguments: args,
        },
        {
          timeout: tool.timeoutMs,
          maxTotalTimeout: tool.timeoutMs,
        }
      );
      return formatMcpToolResult(result);
    } catch (err: unknown) {
      if (shouldInvalidateAfterCallError(err)) {
        this.invalidateServer(tool.serverName);
      }
      this.log(
        `MCP tool実行エラー(${tool.serverName}/${tool.originalName}): ${err instanceof Error ? err.message : String(err)}`
      );
      return `Error: MCP tool "${call.function.name}" execution failed.`;
    }
  }
}

export class McpClientManager implements McpToolRuntimeProvider {
  private readonly connectedServers = new Map<string, ConnectedMcpServer>();
  private readonly connectPromises = new Map<
    string,
    Promise<ConnectedMcpServer | null>
  >();
  private readonly failures = new Map<string, { until: number }>();
  private readonly invalidationGenerations = new Map<string, number>();
  private readonly connectingTransports = new Set<Transport>();
  private closed = false;

  constructor(
    private readonly servers: Record<string, McpServerConfig> | undefined,
    private readonly options: McpClientManagerOptions
  ) {}

  public hasConfiguredServers(): boolean {
    return Object.keys(this.servers ?? {}).length > 0;
  }

  public async createRuntime(
    policy: McpToolRuntimePolicy
  ): Promise<McpToolRuntime> {
    if (this.closed) return new EmptyMcpToolRuntime();

    const entries = Object.entries(this.servers ?? {}).filter(
      ([, serverConfig]) =>
        serverConfig.enabled !== false &&
        serverAllowedForPolicy(serverConfig, policy)
    );
    if (entries.length === 0) return new EmptyMcpToolRuntime();

    const connected = await Promise.all(
      entries.map(([name, serverConfig]) =>
        this.ensureServer(name, serverConfig)
      )
    );
    const tools = uniquifyExposedToolNames(
      connected
        .filter((server): server is ConnectedMcpServer => server != null)
        .flatMap((server) => server.tools)
    );
    if (tools.length === 0) return new EmptyMcpToolRuntime();

    return new ConnectedMcpToolRuntime(
      tools,
      (serverName) => this.invalidateServer(serverName),
      this.options.log
    );
  }

  public invalidateServer(serverName: string): void {
    this.invalidationGenerations.set(
      serverName,
      (this.invalidationGenerations.get(serverName) ?? 0) + 1
    );
    const server = this.connectedServers.get(serverName);
    this.connectedServers.delete(serverName);
    this.connectPromises.delete(serverName);
    if (server) {
      void server.client.close().catch(() => {});
    }
  }

  public async close(): Promise<void> {
    this.closed = true;
    // stdioは negotiation probe の子プロセス後始末を待つ必要があるが、
    // remote transportはcloseしてもconnect promiseが残ることがあるため待たない。
    const pending = [...this.connectPromises.entries()]
      .filter(([name]) => this.servers?.[name]?.command != null)
      .map(([, promise]) => promise);
    const servers = [...this.connectedServers.values()];
    const connectingTransports = [...this.connectingTransports];
    this.connectedServers.clear();
    this.connectPromises.clear();

    const closeOperations = [
      ...connectingTransports.map((transport) =>
        transport.close().catch(() => {})
      ),
      ...servers.map((server) => server.client.close().catch(() => {})),
    ];
    // SDKはstdio serverへstdin close後2秒、SIGTERM後2秒でSIGKILLする。
    // その処理を確実に発火させつつ、shutdownの強制終了猶予(8秒)より前に
    // DB保存へ進めるよう上限を設ける。
    await settleWithTimeout(
      Promise.allSettled([...pending, ...closeOperations]),
      5_000
    );
  }

  private async ensureServer(
    name: string,
    config: McpServerConfig
  ): Promise<ConnectedMcpServer | null> {
    const existing = this.connectedServers.get(name);
    if (existing) {
      await this.refreshToolsIfStale(existing);
      return existing;
    }

    const failure = this.failures.get(name);
    if (failure && failure.until > Date.now()) return null;

    const existingPromise = this.connectPromises.get(name);
    if (existingPromise) return existingPromise;

    const generation = this.invalidationGenerations.get(name) ?? 0;
    let promise: Promise<ConnectedMcpServer | null>;
    promise = this.connectServer(name, config)
      .then((server) => {
        if (
          this.closed ||
          (this.invalidationGenerations.get(name) ?? 0) !== generation
        ) {
          void server.client.close().catch(() => {});
          return null;
        }
        this.failures.delete(name);
        this.connectedServers.set(name, server);
        return server;
      })
      .catch((err: unknown) => {
        if ((this.invalidationGenerations.get(name) ?? 0) !== generation) {
          return null;
        }
        this.failures.set(name, {
          until: Date.now() + CONNECT_FAILURE_RETRY_MS,
        });
        this.options.log(
          `MCPサーバー接続失敗(${name}): ${err instanceof Error ? err.message : String(err)}`
        );
        return null;
      })
      .finally(() => {
        if (this.connectPromises.get(name) === promise) {
          this.connectPromises.delete(name);
        }
      });
    this.connectPromises.set(name, promise);
    return promise;
  }

  private async refreshToolsIfStale(server: ConnectedMcpServer): Promise<void> {
    if (Date.now() - server.discoveredAt < DISCOVERY_TTL_MS) return;
    try {
      const listed = await server.client.listTools(undefined, {
        cacheMode: 'refresh',
        timeout: server.config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
      server.tools = this.discoverTools(
        server.name,
        server.config,
        server.client,
        listed.tools
      );
      server.discoveredAt = Date.now();
    } catch (err: unknown) {
      this.options.log(
        `MCP tools再取得失敗(${server.name}): ${err instanceof Error ? err.message : String(err)}`
      );
      server.discoveredAt = Date.now();
    }
  }

  private createClient(): Client {
    return new Client(
      {
        name: this.options.clientName ?? 'misskey-ai',
        version: this.options.clientVersion ?? '0.0.0',
      },
      {
        versionNegotiation: { mode: 'auto' },
        inputRequired: { autoFulfill: false },
      }
    );
  }

  private async connectWithTransport(
    transport: Transport,
    timeoutMs: number
  ): Promise<Client> {
    const client = this.createClient();
    let timeout: NodeJS.Timeout | undefined;
    this.connectingTransports.add(transport);
    try {
      await Promise.race([
        client.connect(transport, { timeout: timeoutMs }),
        new Promise<never>((_resolve, reject) => {
          timeout = setTimeout(() => {
            reject(
              new Error(
                `MCP transport connection timed out after ${timeoutMs}ms`
              )
            );
          }, timeoutMs);
        }),
      ]);
      return client;
    } catch (err) {
      await client.close().catch(() => {});
      throw err;
    } finally {
      this.connectingTransports.delete(transport);
      if (timeout) clearTimeout(timeout);
    }
  }

  private async connectRemoteServer(
    config: McpServerConfig,
    timeoutMs: number
  ): Promise<Client> {
    const url = new URL(config.url as string);
    const headers = resolveValueReferencesRecord(config.headers);
    const requestInit =
      Object.keys(headers).length > 0 ? { headers } : undefined;
    const transport = config.transport ?? 'auto';

    const connectStreamable = () =>
      this.connectWithTransport(
        new StreamableHTTPClientTransport(url, { requestInit }),
        timeoutMs
      );
    const connectSse = () =>
      this.connectWithTransport(
        new SSEClientTransport(url, { requestInit }),
        timeoutMs
      );

    if (transport === 'streamable-http') return connectStreamable();
    if (transport === 'sse') return connectSse();

    try {
      return await connectStreamable();
    } catch (streamableErr: unknown) {
      try {
        return await connectSse();
      } catch (sseErr: unknown) {
        const streamableMessage =
          streamableErr instanceof Error
            ? streamableErr.message
            : String(streamableErr);
        const sseMessage =
          sseErr instanceof Error ? sseErr.message : String(sseErr);
        throw new Error(
          `streamable HTTP接続に失敗(${streamableMessage}) / SSE fallbackにも失敗(${sseMessage})`
        );
      }
    }
  }

  private async connectServer(
    name: string,
    config: McpServerConfig
  ): Promise<ConnectedMcpServer> {
    const timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let client: Client;
    if (config.command) {
      const env = {
        ...getDefaultEnvironment(),
        ...resolveValueReferencesRecord(config.env),
      };
      client = await this.connectWithTransport(
        new StdioClientTransport({
          command: config.command,
          args: config.args,
          cwd: config.cwd,
          env,
        }),
        timeoutMs
      );
    } else {
      client = await this.connectRemoteServer(config, timeoutMs);
    }

    try {
      const listed = await client.listTools(undefined, { timeout: timeoutMs });
      const tools = this.discoverTools(name, config, client, listed.tools);
      return {
        name,
        config,
        client,
        tools,
        discoveredAt: Date.now(),
      };
    } catch (err) {
      await client.close().catch(() => {});
      throw err;
    }
  }

  private discoverTools(
    serverName: string,
    config: McpServerConfig,
    client: Client,
    tools: Tool[]
  ): ConnectedMcpTool[] {
    const maxTools = config.maxTools ?? DEFAULT_MAX_TOOLS_PER_SERVER;
    const usedNames = new Set<string>();
    const exposed = tools
      .filter((tool) => shouldExposeTool(config, tool.name))
      .slice(0, maxTools)
      .map((tool) => {
        const exposedName = exposeMcpToolName(serverName, tool.name, (name) =>
          usedNames.has(name)
        );
        usedNames.add(exposedName);
        return {
          serverName,
          originalName: tool.name,
          exposedName,
          description: buildToolDescription(serverName, tool),
          inputSchema: tool.inputSchema,
          timeoutMs: config.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxCallsPerTurn: config.maxCallsPerTurn ?? DEFAULT_MAX_CALLS_PER_TURN,
          client,
        };
      });

    const allowedCount = tools.filter((tool) =>
      shouldExposeTool(config, tool.name)
    ).length;
    if (allowedCount > exposed.length) {
      this.options.log(
        `MCP server "${serverName}" のtool数が上限を超えたため ${exposed.length}/${allowedCount} 件だけ公開します`
      );
    }
    return exposed;
  }
}
