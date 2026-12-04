const graphemeSegmenter = new Intl.Segmenter(undefined, {
  granularity: 'grapheme',
});

/**
 * 文字列のコードポイント数を返す。
 * Misskey のノート文字数上限など、コードポイント単位の上限判定に使う。
 */
export function codePointLength(text: string): number {
  let length = 0;
  for (const _codePoint of text) length++;
  return length;
}

/** 文字列を書記素クラスタ（絵文字の ZWJ 連結や国旗なども 1 要素）に分割する。 */
export function splitGraphemes(text: string): string[] {
  return Array.from(graphemeSegmenter.segment(text), ({ segment }) => segment);
}

/**
 * コードポイント数が `maxCodePoints` 以内になるよう切り詰める。
 * 書記素クラスタの途中では切らず、収まらないクラスタは丸ごと落とす。
 */
export function truncateCodePoints(
  text: string,
  maxCodePoints: number
): string {
  let used = 0;
  let end = 0;
  for (const { segment, index } of graphemeSegmenter.segment(text)) {
    used += codePointLength(segment);
    if (used > maxCodePoints) return text.slice(0, end);
    end = index + segment.length;
  }
  return text;
}
