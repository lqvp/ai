import config from '@/config/index.js';
import { todayKey } from '@/services/clock.js';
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
  /** 今日の作文を投稿する予定時刻(エポックms)。未取得ならundefined */
  getScheduledCompositionAt: () => number | undefined;
  setScheduledCompositionAt: (ms: number) => void;
  /** テスト用の乱数ソース */
  random?: () => number;
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function buildKeywordCompositionPrompt(keywords: string[]): string {
  return `あなたはMisskeyで活動する藍という名前の女の子のbotです。
前回の作文以降に、あなたはタイムラインを読んで次の単語を新しく覚えました: ${keywords
    .map((k) => `「${k}」`)
    .join('、')}

これらの単語の中から、文章に自然に入れられるものだけを選んで、
藍らしい自然なひとことの文章を書いてください。
すべての単語を無理に使う必要はありません。変な単語や、文章に入らない単語は使わなくて構いません。

実際に使った単語が分かるように、文末または文中で
「今日覚えた「〇〇」と「△△」を使ってみました！」のように、選んだ単語を明示してください。

もし自然に使える単語がなければ、無理に使わず、
「こんな言葉を覚えたのですが、使い方がよくわからなくて...」のように、
覚えた単語の一部に触れながら困惑する藍らしい文章にしてください。

ルール:
- 出力は投稿本文だけ(前置きや説明は書かない)
- 単語をただ羅列せず、自然な文章にする
- 100文字程度までの短めの文章にする
- 本文中にハッシュタグは付けない`;
}

function startOfJstDay(now: number): number {
  const jstNow = now + 9 * 60 * 60 * 1000;
  return Math.floor(jstNow / DAY_MS) * DAY_MS - 9 * 60 * 60 * 1000;
}

function scheduledTimeForDayStart(
  dayStart: number,
  random: () => number
): number {
  return dayStart + Math.floor(random() * DAY_MS);
}

/**
 * 覚えた単語を題材にした文章をLLMに書かせ、1日1回ランダムな時刻に投稿する。
 * 単語が0個の日は投稿しない。使う単語数はLLMに委ね、すべて必須にはしない。
 */
export async function maybePostKeywordComposition(
  deps: KeywordCompositionDeps
): Promise<void> {
  const { log } = deps;

  const dateKey = todayKey();
  if (deps.getLastCompositionDate() === dateKey) return;

  const now = Date.now();
  const random = deps.random ?? Math.random;
  let scheduledAt = deps.getScheduledCompositionAt();
  const todayStart = startOfJstDay(now);
  if (scheduledAt == null) {
    scheduledAt = scheduledTimeForDayStart(todayStart, random);
    deps.setScheduledCompositionAt(scheduledAt);
  }

  if (now < scheduledAt) return;

  // 予定時刻を過ぎていたら日付またぎ後でも実行し、深夜枠だけを
  // 投稿できない日が出ないようにする。実行日の翌日分を先に抽選する。
  deps.setScheduledCompositionAt(
    scheduledTimeForDayStart(todayStart + DAY_MS, random)
  );

  // 0個でも「その日の実行済み」として記録し、同日の再評価を防ぐ
  deps.setLastCompositionDate(dateKey);

  // 前回実行時からの watermark で集計し、投稿時刻がランダムでも単語が抜けないようにする。
  // 初回は直近24時間にフォールバックする
  const sinceMs = deps.getLastCompositionAt() ?? now - DAY_MS;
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
    : config.llm.gemini?.apiKey || '';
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

    await deps.post({ text: normalizedText });
  } catch (error: unknown) {
    log(
      `単語作文ノート処理中に例外が発生したため投稿をスキップします: ${String(error)}`
    );
  }
}
