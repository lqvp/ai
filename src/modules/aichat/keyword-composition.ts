import config from '@/config/index.js';
import { getZonedParts, nowHour, todayKey } from '@/services/clock.js';
import { getGeminiApiUrl } from './constants.js';
import { resolveOpenaiSettings } from './openai-settings.js';
import type { AiChat, Base64File } from './types.js';

export type KeywordCompositionDeps = {
  log: (message: string) => void;
  getProvider: () => 'gemini' | 'openai';
  genText: (
    aiChat: AiChat,
    files: Base64File[]
  ) => Promise<
    | string
    | { error: true; errorCode?: number | null; errorMessage?: string | null }
    | null
  >;
  post: (options: { text: string }) => Promise<unknown>;
  /** その日(JST)に覚えた単語を返す */
  getTodaysKeywords: () => string[];
  getLastCompositionDate: () => string | undefined;
  setLastCompositionDate: (dateKey: string) => void;
};

export const KEYWORD_COMPOSITION_HOUR = 21;

/**
 * 指定時刻のJSTでの日付変更点(0:00 JST)をUTCエポックmsで返す。
 * JSTは固定UTC+9でDSTがないため単純な引き算で求められる。
 */
export function startOfDayJstMs(date: Date = new Date()): number {
  const { year, month, day } = getZonedParts(date, 'Asia/Tokyo');
  return Date.UTC(year, month - 1, day, 0, 0, 0) - 9 * 60 * 60 * 1000;
}

export function buildKeywordCompositionPrompt(keywords: string[]): string {
  return `あなたはMisskeyで活動する藍という名前の女の子のbotです。
今日、あなたはタイムラインを読んで次の単語を新しく覚えました: ${keywords
    .map((k) => `「${k}」`)
    .join('、')}

これらの単語を【すべて】使って、藍らしい自然なひとことの文章を書いてください。
「こんなことを覚えたから使ってみようと思います！」のように、覚えた単語を
自分から使ってみること自体に触れる前向きな感じにしてください。

ルール:
- 出力は投稿本文だけ(前置きや説明は書かない)
- 単語を無理なく自然に使うこと。ただの羅列にしない
- 100文字程度までの短めの文章にする
- 本文中にハッシュタグは付けない`;
}

/**
 * その日覚えた単語をすべて使った文章をLLMに書かせ、1日1回(21時JST)投稿する。
 * 単語が0個の日は投稿しない。
 */
export async function maybePostKeywordComposition(
  deps: KeywordCompositionDeps
): Promise<void> {
  const { log } = deps;

  if (nowHour() !== KEYWORD_COMPOSITION_HOUR) return;

  const dateKey = todayKey();
  if (deps.getLastCompositionDate() === dateKey) return;
  // 0個でも「その日の実行済み」として記録し、同日の再評価を防ぐ
  deps.setLastCompositionDate(dateKey);

  const keywords = deps.getTodaysKeywords();
  if (keywords.length === 0) {
    log('本日覚えた単語がないため、単語作文ノートは投稿しません');
    return;
  }

  const provider = deps.getProvider();
  const openaiSettings = provider === 'openai' ? resolveOpenaiSettings() : null;
  const apiKey = openaiSettings
    ? openaiSettings.apiKey || ''
    : config.gemini?.apiKey || '';
  const apiUrl = openaiSettings ? openaiSettings.apiUrl : getGeminiApiUrl();

  const aiChat: AiChat = {
    question: '',
    prompt: buildKeywordCompositionPrompt(keywords),
    api: apiUrl,
    key: apiKey || '',
    fromMention: false,
  };

  try {
    const text = await deps.genText(aiChat, []);

    if (text != null && typeof text === 'object') {
      log(
        `単語作文ノートの生成でエラーのため投稿をスキップします: code=${text.errorCode} message=${text.errorMessage}`
      );
      return;
    }
    if (typeof text !== 'string') return;

    const normalizedText = text.trim();
    if (normalizedText === '') {
      log('単語作文ノートの生成結果が空文字のため投稿をスキップします。');
      return;
    }
    if (normalizedText.includes('[object Object]')) {
      log('単語作文ノートの生成結果が不正なため投稿をスキップします。');
      return;
    }

    await deps.post({ text: normalizedText });
  } catch (error: unknown) {
    log(
      `単語作文ノート処理中に例外が発生したため投稿をスキップします: ${String(error)}`
    );
  }
}
