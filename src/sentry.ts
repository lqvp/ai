import * as Sentry from '@sentry/node';
import config from '@/config/index.js';
import {
  listValueReferenceNames,
  resolveValueReferences,
} from '@/config/value-references.js';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

let sentryEnabled = false;
let secretValues: string[] = [];

const SENSITIVE_KEY_PATTERN =
  /token|secret|password|api[-_]?key|authorization|cookie/i;
// `input_tokens` / `maxTokens` のような件数キーは redact しない
const TOKEN_COUNT_KEY_PATTERN =
  /(?:input|output|total|max|prompt|completion|cached|reasoning|audio|prediction)[-_.]?tokens(?![a-z])/gi;
const AUTH_SCHEME_PATTERN = /^(?:Bearer|Basic|Token)(?:\s+(.*))?$/i;
const MIN_SECRET_LENGTH = 4;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_PATTERN.test(key.replace(TOKEN_COUNT_KEY_PATTERN, ''));
}

/** MCPのheaders/envのうちcredentialらしい値を、実行時に解決した形で集める。 */
function collectMcpSecretValues(): string[] {
  const values: string[] = [];
  const servers = config.aichat?.tools?.mcpServers ?? {};
  for (const server of Object.values(servers)) {
    for (const record of [server?.headers, server?.env]) {
      for (const [key, raw] of Object.entries(record ?? {})) {
        if (typeof raw !== 'string') continue;
        const sensitive =
          isSensitiveKey(key) ||
          listValueReferenceNames(raw).some((name) => isSensitiveKey(name));
        if (!sensitive) continue;
        const resolved = resolveValueReferences(raw, config).trim();
        const scheme = AUTH_SCHEME_PATTERN.exec(resolved);
        if (scheme) {
          // 参照が未解決で scheme だけ残った値は secret として扱わない
          const credential = scheme[1]?.trim();
          if (!credential) continue;
          values.push(credential);
        }
        values.push(resolved);
      }
    }
  }
  return values;
}

function collectSecretValues(): string[] {
  const values = [
    config.bot?.token,
    config.llm?.openai?.apiKey,
    config.integrations?.exa?.apiKey,
    config.integrations?.kagi?.apiKey,
    config.sentry?.dsn,
    ...collectMcpSecretValues(),
  ];
  if (config.sentry?.dsn) {
    try {
      const dsn = new URL(config.sentry.dsn);
      values.push(dsn.username, dsn.password);
    } catch {}
  }
  return [...new Set(values)]
    .filter(
      (value): value is string =>
        typeof value === 'string' && value.trim().length >= MIN_SECRET_LENGTH
    )
    .sort((a, b) => b.length - a.length);
}

function scrubString(value: string): string {
  let out = value;
  for (const secret of secretValues) {
    out = out.split(secret).join('[redacted]');
  }
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [redacted]')
    .replace(
      /([?&](?:i|token|api[-_]?key|password|secret)=)[^&\s]+/gi,
      '$1[redacted]'
    );
}

function scrubValue(
  value: unknown,
  key?: string,
  seen = new WeakSet<object>()
): unknown {
  if (key != null && isSensitiveKey(key)) return '[redacted]';
  if (typeof value === 'string') return scrubString(value);
  if (value == null || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    const out = value.map((entry) => scrubValue(entry, undefined, seen));
    seen.delete(value);
    return out;
  }
  const out: Record<string, unknown> = {};
  for (const [entryKey, entry] of Object.entries(value)) {
    out[entryKey] = scrubValue(entry, entryKey, seen);
  }
  seen.delete(value);
  return out;
}

/** イベント送信前のscrubだけを独立テストできるように公開する。 */
export function scrubSentryData<T>(value: T): T {
  return scrubValue(value) as T;
}

export function isSentryEnabled(): boolean {
  return sentryEnabled;
}

export function initSentry(log?: (message: string) => void): boolean {
  const sentryConfig = config.sentry;
  if (sentryConfig?.enabled !== true) return false;

  secretValues = collectSecretValues();
  const disabledIntegrations = new Set([
    'OnUncaughtException',
    'OnUnhandledRejection',
    // stack frame の local variable には投稿本文や認証済みAPIパラメータが入りうる
    'LocalVariablesAsync',
    ...(sentryConfig.disabledIntegrations ?? []),
  ]);

  Sentry.init({
    dsn: sentryConfig.dsn,
    release: sentryConfig.release ?? `ai@${pkg._v}`,
    environment:
      sentryConfig.environment ?? process.env.NODE_ENV ?? 'production',
    tracesSampleRate: sentryConfig.tracesSampleRate ?? 0.2,
    maxBreadcrumbs: 0,
    tracePropagationTargets: [],
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      urlQueryParams: false,
      httpBodies: [],
      graphQL: { document: false, variables: false },
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
      genAI: { inputs: false, outputs: false },
      mcp: { inputs: false, outputs: false },
    },
    integrations: (defaults) =>
      defaults.filter(
        (integration) => !disabledIntegrations.has(integration.name)
      ),
    beforeSend: (event) => scrubSentryData(event),
    beforeSendSpan: (span) => scrubSentryData(span),
  });
  sentryEnabled = true;
  log?.('Sentry initialized');
  return true;
}

export function captureSentryException(
  err: unknown,
  context: { source: string; module?: string; extra?: Record<string, unknown> }
): void {
  if (!sentryEnabled) return;
  Sentry.withScope((scope) => {
    scope.setTag('source', context.source);
    if (context.module) scope.setTag('module', context.module);
    if (context.extra) {
      scope.setExtras(scrubSentryData(context.extra));
    }
    Sentry.captureException(err);
  });
}

export type SentrySpanAttributes = Record<
  string,
  string | number | boolean | undefined
>;

/** callback内で結果由来のattributeを追加するための最小handle。 */
export type SentrySpanHandle = {
  setAttributes(attributes: SentrySpanAttributes): void;
};

const NOOP_SPAN_HANDLE: SentrySpanHandle = { setAttributes: () => {} };

export function startSentrySpan<T>(
  options: {
    name: string;
    op: string;
    module?: string;
    attributes?: Record<string, string | number | boolean>;
  },
  fn: (span: SentrySpanHandle) => T
): T {
  if (!sentryEnabled) return fn(NOOP_SPAN_HANDLE);
  return Sentry.startSpan(
    {
      name: options.name,
      op: options.op,
      attributes: {
        ...(options.module ? { module: options.module } : {}),
        ...options.attributes,
      },
    },
    (span) =>
      fn({
        setAttributes: (attributes) => span.setAttributes(attributes),
      })
  );
}

export async function closeSentry(): Promise<void> {
  if (!sentryEnabled) return;
  await Sentry.close(4_000);
  sentryEnabled = false;
}
