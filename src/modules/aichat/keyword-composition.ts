import config from '@/config/index.js';
import { nowHour, todayKey } from '@/services/clock.js';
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
  /** sinceMs以降に覚えた単語を返す */
  getKeywordsSince: (sinceMs: number) => string[];
  getLastCompositionDate: () => string | undefined;
  setLastCompositionDate: (dateKey: string) => void;
  /** 前回作文を実行した時刻(エポックms)。未取得ならundefined */
  getLastCompositionAt: () => number | undefined;
  setLastCompositionAt: (ms: number) => void;
};

export const KEYWORD_COMPOSITION_HOUR = 21;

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

  // 21時以降〜同日中なら投稿を許容し、再起動等で21時台を逃しても当日投稿できるようにする
  if (nowHour() < KEYWORD_COMPOSITION_HOUR) return;

  const dateKey = todayKey();
  if (deps.getLastCompositionDate() === dateKey) return;
  // 0個でも「その日の実行済み」として記録し、同日の再評価を防ぐ
  deps.setLastCompositionDate(dateKey);

  // 前回実行時からの watermark で集計し、集計遅延で単語が抜けないようにする。
  // 初回は直近24時間にフォールバックする
  const now = Date.now();
  const sinceMs = deps.getLastCompositionAt() ?? now - 24 * 60 * 60 * 1000;
  const keywords = deps.getKeywordsSince(sinceMs);
  // watermarkは評価ごとに必ず進める。生成失敗時の再挑戦はしないが、
  // 集計遅延や初回実行で単語が永久に抜けることもない
  deps.setLastCompositionAt(now);
  if (keywords.length === 0) {
    log('覚えた単語がないため、単語作文ノートは投稿しません');
    return;
  }

  const provider = deps.getProvider();
  const openaiSettings = provider === 'openai' ? resolveOpenaiSettings() : null;
  const apiKey = openaiSettings
    ? openaiSettings.apiKey || ''
    : config.gemini?.apiKey || '';
  const apiUrl = openaiSettings ? openaiSettings.apiUrl : getGeminiApiUrl();

  const aiChat: AiChat = {
    question: '指示どおりに作文して、投稿本文だけを出力してください。',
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
    // 部分一致の誤判定を避けるため、長い単語から順に使われた箇所を
    // 同じ長さのマスクで埋める(削除だと前後が連結して別単語が錯誤生成される)
    // (「京都」と「東京都」のように包含関係がある単語対策)
    const chars = normalizedText.split('');
    const unused: string[] = [];
    for (const k of [...keywords].sort((a, b) => b.length - a.length)) {
      const idx = chars.join('').indexOf(k);
      if (idx === -1) {
        unused.push(k);
      } else {
        for (let i = idx; i < idx + k.length; i++) chars[i] = '\0';
      }
    }
    if (unused.length > 0) {
      log(
        `生成結果に使われていない単語があるため投稿をスキップします: ${unused.join(', ')}`
      );
      return;
    }

    await deps.post({ text: normalizedText });
  } catch (error: unknown) {
    log(
      `単語作文ノート処理中に例外が発生したため投稿をスキップします: ${String(error)}`
    );
  }
}
