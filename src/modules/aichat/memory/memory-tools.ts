import { tokenizeForRetrieval } from './memory-normalize.js';
import { hasQueryRelevance, scoreMemoryForQuery } from './memory-retriever.js';
import type { AichatMemoryStore } from './memory-store.js';
import type { MemoryEntry } from './types.js';
import type { OpenaiFunctionTool, OpenaiToolCall } from '../types.js';

export const MEMORY_TOOL_SEARCH = 'memory_search';

const MAX_RESULTS = 8;
const MAX_RESULT_CHARS = 6000;
const DAY_MS = 86_400_000;
const GENERIC_MEMORY_QUERY_TOKENS = new Set([
  'について',
  '教えて',
  'おしえて',
  'ください',
  '確認',
  '調べて',
  '見て',
  '知りたい',
  '聞きたい',
]);
const MEMORY_META_REFERENCE_PATTERN =
  /(?:メモリ|記憶)\s*(?:から|の中(?:から|に)?|を\s*(?:参照|見|検索|調べ|確認|思い出))/;
const BROAD_PROFILE_QUERY_TOKENS = new Set([
  '普段',
  '日常',
  '生活',
  '生活リズム',
  'リズム',
  '習慣',
  '悩み',
  '相談',
  '人柄',
  '最近',
  '様子',
  '活動',
  '近況',
  '趣味',
  '好み',
  '性格',
  '傾向',
  '紹介',
  '助言',
  '励まし',
  '応援',
  'アドバイス',
]);

export type MemoryToolUserResolution = {
  userId: string;
  acct?: string;
};

export type MemoryToolContext = {
  store: AichatMemoryStore;
  resolveUser: (reference: string) => Promise<MemoryToolUserResolution | null>;
  /** memory opt-outと藍チャット応答停止の両方を判定する。 */
  isUserOptedOut?: (userId: string) => Promise<boolean>;
  /** private memoryを返した際に、公開返答の漏えい検査用へ内容を共有する。 */
  onPrivateMemoriesRead?: (contents: string[]) => void;
  now?: () => number;
};

/** master だけに公開する、明示参照用の長期記憶検索ツール。 */
export function buildMemoryToolSpecs(): OpenaiFunctionTool[] {
  return [
    {
      type: 'function',
      function: {
        name: MEMORY_TOOL_SEARCH,
        description:
          'masterが明示的に依頼したときだけ、指定ユーザーの長期記憶を検索します。userは必須です。他ユーザーについて記憶から助言・紹介・確認を求められたときに使い、記憶が無い場合は公開情報ツールへ切り替えてください。private memoryも助言・励ましの材料に使えますが、公開返信では非公開の具体的な事実そのものや敏感な具体事情、逐語引用を伏せ、行動改善へ言い換えてください。',
        parameters: {
          type: 'object',
          properties: {
            user: {
              type: 'string',
              description:
                '対象ユーザー。@name@host、@name、ユーザーIDのいずれか',
            },
            query: {
              type: 'string',
              description:
                '探したい話題や目的。省略時は対象ユーザーの重要な記憶を返す',
            },
            limit: {
              type: 'number',
              description: '取得件数（最大8）',
            },
          },
          required: ['user'],
        },
      },
    },
  ];
}

function parseArgs(call: OpenaiToolCall): {
  ok: boolean;
  value?: Record<string, unknown>;
  error?: string;
} {
  try {
    const parsed = JSON.parse(call.function.arguments || '{}');
    if (parsed == null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: 'arguments must be a JSON object.' };
    }
    return { ok: true, value: parsed as Record<string, unknown> };
  } catch (err: unknown) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, error: `arguments JSON parse failed: ${detail}` };
  }
}

function optionalString(
  args: Record<string, unknown>,
  key: string
): string | null {
  const value = args[key];
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null;
}

function clampLimit(value: unknown): number {
  if (typeof value !== 'number' || Number.isNaN(value) || value < 1) return 5;
  return Math.min(Math.floor(value), MAX_RESULTS);
}

function isRetrievable(entry: MemoryEntry, now: number): boolean {
  return (
    entry.status === 'active' &&
    !entry.supersededBy &&
    (entry.expiresAt == null || entry.expiresAt > now)
  );
}

function formatDateJst(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('ja-JP', {
    timeZone: 'Asia/Tokyo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}

function formatAgeDays(lastConfirmedAt: number, now: number): number {
  return Math.max(0, Math.floor((now - lastConfirmedAt) / DAY_MS));
}

function formatMemory(entry: MemoryEntry, now: number): string {
  return [
    `- kind: ${entry.kind}`,
    `  visibility: ${entry.visibility ?? 'private'}`,
    `  importance: ${entry.importance}`,
    `  confidence: ${entry.confidence.toFixed(2)}`,
    `  last_confirmed: ${formatDateJst(entry.lastConfirmedAt)} (${formatAgeDays(entry.lastConfirmedAt, now)}日前)`,
    `  content: ${entry.content}`,
  ].join('\n');
}

/** memory_search を実行する。master専用ツールなので visibility 自体は隠さず、公開可否はLLM側へ明示する。 */
export async function executeMemoryToolCall(
  call: OpenaiToolCall,
  ctx: MemoryToolContext
): Promise<string> {
  if (call.function.name !== MEMORY_TOOL_SEARCH) {
    return `Error: unknown memory tool "${call.function.name}".`;
  }
  const parsed = parseArgs(call);
  if (!parsed.ok) return `Error: ${call.function.name} ${parsed.error}`;
  const args = parsed.value as Record<string, unknown>;

  const userReference = optionalString(args, 'user');
  if (!userReference) {
    return `Error: ${MEMORY_TOOL_SEARCH} requires a non-empty "user" string.`;
  }
  const query = optionalString(args, 'query') ?? '';
  const limit = clampLimit(args.limit);
  const now = ctx.now?.() ?? Date.now();

  const resolved = await ctx.resolveUser(userReference);
  if (!resolved) {
    return `Error: ユーザー "${userReference}" を解決できませんでした。ユーザー名/hostまたはユーザーIDを確認し、必要なら misskey_search_users や misskey_user_notes で公開情報を調べてください。`;
  }
  const optedOut = ctx.isUserOptedOut
    ? await ctx.isUserOptedOut(resolved.userId)
    : await ctx.store.isMemoryOptedOut(resolved.userId);
  if (optedOut) {
    return `対象ユーザー ${resolved.acct ?? resolved.userId} は長期記憶の保存・参照または藍チャット応答を停止しています。memoryは使わず、公開情報だけを使うか、できない旨を簡潔に伝えてください。`;
  }

  const contentTokens = [...tokenizeForRetrieval(query)].filter(
    (token) => !GENERIC_MEMORY_QUERY_TOKENS.has(token)
  );
  const usesMemoryMetaReference = MEMORY_META_REFERENCE_PATTERN.test(query);
  const hasSpecificTopicToken = contentTokens.some(
    (token) =>
      token !== 'メモリ' &&
      token !== '記憶' &&
      !BROAD_PROFILE_QUERY_TOKENS.has(token)
  );
  const queryTokens = new Set(
    contentTokens.filter(
      (token) =>
        (hasSpecificTopicToken && !usesMemoryMetaReference) ||
        (token !== 'メモリ' && token !== '記憶')
    )
  );
  const isBroadProfileQuery =
    queryTokens.size === 0 ||
    [...queryTokens].every((token) => BROAD_PROFILE_QUERY_TOKENS.has(token));
  const entries = (await ctx.store.getEntries())
    .filter(
      (entry) =>
        entry.userId === resolved.userId &&
        entry.scope !== 'bot' &&
        isRetrievable(entry, now) &&
        (isBroadProfileQuery || hasQueryRelevance(entry, queryTokens, now))
    )
    .sort((a, b) => {
      const diff =
        scoreMemoryForQuery(b, queryTokens, now) -
        scoreMemoryForQuery(a, queryTokens, now);
      if (diff !== 0) return diff;
      return b.lastConfirmedAt - a.lastConfirmedAt;
    })
    .slice(0, limit);

  const profileSummary = await ctx.store.getProfileSummary(resolved.userId);
  const privateContents = entries
    .filter((entry) => (entry.visibility ?? 'private') === 'private')
    .map((entry) => entry.content);
  if (profileSummary?.content) privateContents.push(profileSummary.content);
  if (privateContents.length > 0) {
    ctx.onPrivateMemoriesRead?.(privateContents);
  }
  const sections: string[] = [
    `target_user: ${resolved.acct ?? '(acct不明)'}`,
    `target_user_id: ${resolved.userId}`,
    `memory_count: ${entries.length}`,
  ];
  if (profileSummary?.content) {
    sections.push(`profile_summary: ${profileSummary.content}`);
  }
  if (entries.length > 0) {
    sections.push('memories:');
    sections.push(...entries.map((entry) => formatMemory(entry, now)));
  } else {
    sections.push(
      'memories: []',
      '一致する長期記憶はありません。この事実だけで諦めず、依頼が公開情報で足りる場合は misskey_user_notes などの公開情報ツールを使ってください。'
    );
  }
  sections.push(
    'privacy_notice: この結果にはprivate memoryが含まれることがあります。memoryは助言・励ましの材料に使えますが、公開返信では非公開の具体的な事実そのもの、医療・金銭・家族/恋愛/性・信条・住所/連絡先・トラウマ等の敏感な具体事情、逐語引用、内部ID/visibility/confidenceを出さず、行動改善へ言い換えた抽象化された助言にしてください。public memoryと公開投稿は根拠として使えます。'
  );
  return sections.join('\n').slice(0, MAX_RESULT_CHARS);
}
