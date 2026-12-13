import type { ChatHistoryItem } from './types.js';

export type HorizonPosture =
  | 'ENGAGE'
  | 'WRAP_UP'
  | 'REACT_PREFERRED'
  | 'STEP_BACK';

export type ConversationHorizonMetrics = {
  /** 直近10分間の同一セッション内往復ターン数（bot発言数） */
  consecutiveBotTurns: number;
  /** ユーザーの最新発言が短い終結シグナル（「おやすみ」「了解」「ありがとう」等）か */
  userClosingSignal: boolean;
  /** ユーザーが明示的に取り消し・自己解決（「やっぱいいや」「間違えた」等）を伝えたか */
  userRetractionSignal: boolean;
  /** 履歴内にオーナー以外の複数ユーザーが混在している割合 (0..1) */
  multiPartyRatio: number;
  /** 算出された推奨姿勢 */
  posture: HorizonPosture;
  /** 3往復超の公開リプを home へ落とすべきか */
  shouldDowngradeVisibility: boolean;
  /** LLMへ渡す簡潔な行動ヒント（ENGAGE 時は undefined） */
  horizonNotice?: string;
};

const TEN_MINUTES_MS = 10 * 60 * 1000;

const CLOSING_SIGNAL_PATTERN =
  /^(?:おやすみ(?:なさい)?|おつかれ(?:さま|様)?(?:でした)?|ありがとう(?:ございます|ございました)?|ありがと|了解(?:です|しました)?|りょうかい|おけ(?:です)?|おっけー?|ok|thx|thanks|またね|ばいばい|バイバイ|じゃね|じゃあね|ではまた|ほな|お先に|おわり|終わり|そっか|なるほど|わかった|わかりました)[!！。.~〜ー\s]*$/i;

const EMOJI_ONLY_PATTERN =
  /^[\p{Extended_Pictographic}\p{Emoji_Component}\s\uFE0F\u200D]+$/u;

const RETRACTION_PATTERN =
  /(?:やっぱ(?:り)?(?:いいや|大丈夫|だいじょうぶ|なんでもない|何でもない|なし|やめ)|自己解決(?:した|しました)?|(?:送信|入力|書き)?間違えた|誤爆(?:した|しました)?|ミスった|なかったことに)/;

const EXPLICIT_QUESTION_PATTERN =
  /[?？]|教えて|調べて|って何|とは$|どう(?:思う|すれば|したら|やって)/;

/** ユーザーが明示的に発言の撤回・自己解決を伝えているか判定する。 */
export function isUserRetractionText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 80) return false;
  return RETRACTION_PATTERN.test(trimmed);
}

/** 挨拶・感謝・相槌のみの短い終結シグナルか判定する。 */
export function isUserClosingText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 28) return false;
  if (EXPLICIT_QUESTION_PATTERN.test(trimmed)) return false;
  return (
    CLOSING_SIGNAL_PATTERN.test(trimmed) || EMOJI_ONLY_PATTERN.test(trimmed)
  );
}

const VISIBILITY_ORDER: Record<string, number> = {
  public: 0,
  home: 1,
  followers: 2,
  specified: 3,
};

/**
 * 親ノートより公開範囲を絶対に広げない単調縮小ルール。
 * 3往復超の連続会話でローカルTLを埋めないよう `public` → `home` へ落とす際に使う。
 */
export function computeSafeReplyVisibility(
  parentVisibility: string | undefined,
  options: { downgradePublicToHome: boolean }
): 'public' | 'home' | 'followers' | 'specified' | undefined {
  if (!parentVisibility) return undefined;
  const normalized = parentVisibility as
    | 'public'
    | 'home'
    | 'followers'
    | 'specified';
  if (!options.downgradePublicToHome) return normalized;
  const parentRank = VISIBILITY_ORDER[normalized] ?? 3;
  const homeRank = VISIBILITY_ORDER.home;
  return parentRank < homeRank ? 'home' : normalized;
}

/**
 * 永続的な気分・疲労ステートを一切持たず、直近スレッド履歴と最新発言のみから
 * 「いつ自然に閉じるか・複数人スレッドから退避するか」を毎回決定論的に算出する。
 */
export function evaluateConversationHorizon(params: {
  history?: readonly ChatHistoryItem[];
  ownerUserId?: string;
  currentSpeakerUserId: string;
  currentText: string;
  isDirectMention: boolean;
  isChat: boolean;
  nowMs?: number;
  downgradePublicAfterTurns?: number;
}): ConversationHorizonMetrics {
  const nowMs = params.nowMs ?? Date.now();
  const history = params.history ?? [];
  const downgradeThreshold = params.downgradePublicAfterTurns ?? 3;

  const recentWindow = history.filter(
    (item) => item.at == null || nowMs - item.at <= TEN_MINUTES_MS
  );
  const consecutiveBotTurns = recentWindow.filter(
    (item) => item.role === 'model'
  ).length;
  const totalBotTurns = history.filter((item) => item.role === 'model').length;

  const userItems = history.filter(
    (item) => item.role === 'user' && !item.contextOnly && item.speakerUserId
  );
  const nonOwnerCount = params.ownerUserId
    ? userItems.filter((item) => item.speakerUserId !== params.ownerUserId)
        .length
    : 0;
  const multiPartyRatio =
    userItems.length > 0 ? nonOwnerCount / userItems.length : 0;

  const userRetractionSignal = isUserRetractionText(params.currentText);
  const userClosingSignal = isUserClosingText(params.currentText);
  const hasExplicitQuestion = EXPLICIT_QUESTION_PATTERN.test(
    params.currentText.trim()
  );

  let posture: HorizonPosture = 'ENGAGE';
  let horizonNotice: string | undefined;

  if (userRetractionSignal && !hasExplicitQuestion) {
    posture = 'REACT_PREFERRED';
    horizonNotice =
      'ユーザーは直前の発言を取り消し・自己解決しています。長文で掘り下げず、[[REACT_ONLY]] または短い優しい相槌1文だけで静かに流してください。';
  } else if (
    !params.isChat &&
    !params.isDirectMention &&
    !hasExplicitQuestion &&
    multiPartyRatio >= 0.4 &&
    userItems.length >= 3
  ) {
    posture = 'STEP_BACK';
    horizonNotice =
      'スレッド内で複数ユーザー同士の会話が進行しています。直接呼び出されていないため割り込まず、[[IGNORE]] または [[REACT_ONLY]] で静かに身を引くことを優先してください。';
  } else if (userClosingSignal && !hasExplicitQuestion && totalBotTurns >= 1) {
    posture = 'REACT_PREFERRED';
    horizonNotice =
      'ユーザーの発言は会話の締めくくり・短い相槌です。新しい質問を投げず、[[REACT_ONLY]] で気持ちよく閉じるか、一言だけの短い挨拶で終えてください。';
  } else if (consecutiveBotTurns >= 5 && !hasExplicitQuestion) {
    posture = 'WRAP_UP';
    horizonNotice =
      '連続した雑談が長く続いています。無理に新しい質問で会話を引き伸ばさず、相手が切り上げやすい自然な結び方を心がけてください。';
  }

  const shouldDowngradeVisibility =
    !params.isChat && totalBotTurns >= downgradeThreshold;

  return {
    consecutiveBotTurns,
    userClosingSignal,
    userRetractionSignal,
    multiPartyRatio,
    posture,
    shouldDowngradeVisibility,
    horizonNotice,
  };
}
