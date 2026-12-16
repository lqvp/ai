import { FALLBACK_REACTION } from './constants.js';
import { callStructuredJson } from './structured-llm.js';

export type InteractionAuditResult = {
  reaction: string | null;
  delta: number;
  note: string | null;
};

export type AuditInteractionParams = {
  userText: string;
  currentNote: string;
  currentScore: number;
  isMaster: boolean;
  emojiPalette: readonly string[];
  allowNoteUpdate: boolean;
  allowReaction: boolean;
  systemPrompt?: string;
  log?: (message: string) => void;
  callLlm?: (
    system: string,
    user: string
  ) => Promise<InteractionAuditResult | null>;
};

const AUDITOR_TIMEOUT_MS = 10_000;
const AUDITOR_MAX_TOKENS = 256;
const MAX_USER_TEXT_CHARS = 500;
const MIN_USER_TEXT_FOR_NOTE = 8;

export function parseAuditResponse(
  obj: Record<string, unknown>,
  allowReaction: boolean,
  allowNoteUpdate: boolean
): InteractionAuditResult {
  const rawReaction = obj.reaction;
  let reaction: string | null = null;
  if (allowReaction && typeof rawReaction === 'string') {
    const trimmed = rawReaction.trim();
    if (trimmed !== '' && trimmed.toLowerCase() !== 'none') {
      reaction = trimmed;
    }
  }

  let delta = 0;
  if (typeof obj.delta === 'number' && Number.isFinite(obj.delta)) {
    delta = Math.max(-5, Math.min(5, Math.trunc(obj.delta)));
  }

  let note: string | null = null;
  if (allowNoteUpdate && typeof obj.note === 'string') {
    const trimmed = obj.note.trim();
    if (trimmed !== '') {
      note = trimmed;
    }
  }

  return { reaction, delta, note };
}

/**
 * Step 2（応答後サイドカー）: ユーザー発言のみを中立に評価し、
 * リアクション・好感度増減・1行メモ更新案を返す。ボット側の返信は絶対に入力しない。
 */
export async function auditInteraction(
  params: AuditInteractionParams
): Promise<InteractionAuditResult> {
  const {
    userText,
    currentNote,
    currentScore,
    isMaster,
    emojiPalette,
    allowNoteUpdate,
    allowReaction,
    systemPrompt,
    log,
    callLlm,
  } = params;

  const trimmedText = userText.trim();
  const fallback: InteractionAuditResult = {
    reaction: allowReaction ? FALLBACK_REACTION : null,
    delta: 0,
    note: null,
  };

  // 画像のみや極端に短いメッセージは LLM を呼ばず決定論的に処理する
  if (trimmedText === '') {
    return {
      reaction: allowReaction ? '👀' : null,
      delta: 0,
      note: null,
    };
  }
  if (trimmedText.length < MIN_USER_TEXT_FOR_NOTE && !allowReaction) {
    return { reaction: null, delta: 0, note: null };
  }

  const canUpdateNote =
    allowNoteUpdate && trimmedText.length >= MIN_USER_TEXT_FOR_NOTE;

  const auditorSystemPrompt = `${
    systemPrompt ??
    'あなたはMisskeyボットの会話評価・メモ監査モジュールです。ユーザーの発言のみから reaction/delta/note をJSON1つで判定してください。'
  }\n【固定出力要件】必ずJSON1つだけを返してください。`;

  const userPayload = JSON.stringify({
    is_master: isMaster,
    current_score: currentScore,
    current_note: currentNote || null,
    allow_reaction: allowReaction,
    allow_note_update: canUpdateNote,
    available_custom_emojis: allowReaction ? emojiPalette : [],
    user_message: trimmedText.slice(0, MAX_USER_TEXT_CHARS),
  });

  const result = callLlm
    ? await callLlm(auditorSystemPrompt, userPayload)
    : await callStructuredJson<InteractionAuditResult>({
        system: auditorSystemPrompt,
        user: userPayload,
        maxTokens: AUDITOR_MAX_TOKENS,
        timeoutMs: AUDITOR_TIMEOUT_MS,
        log,
        parse: (obj) => parseAuditResponse(obj, allowReaction, canUpdateNote),
      });

  if (!result) {
    return fallback;
  }

  return {
    reaction: allowReaction ? result.reaction : null,
    delta: Math.max(-5, Math.min(5, Math.trunc(result.delta))),
    note: canUpdateNote ? result.note : null,
  };
}
