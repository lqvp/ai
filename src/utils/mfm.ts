import { type MfmNode, parse } from 'mfm-js';

type Span = {
  start: number;
  end: number;
  kind?: 'code' | 'url';
  enclosed?: boolean;
};

const CONTEXTUAL_MFM_MARKERS = /[#@*_~`\\$\[\]]/;

/**
 * テキストがMFMとして解釈される構文、または周囲と結び付いて構文を作る記号を含むか判定します。
 * Unicode絵文字は装飾構文ではなく通常の文字として扱います。
 */
export function containsMfmSyntax(text: string): boolean {
  try {
    const hasCompleteSyntax = parse(text).some(
      (node) => node.type !== 'text' && node.type !== 'unicodeEmoji'
    );
    if (hasCompleteSyntax) return true;
  } catch {
    return true;
  }
  return CONTEXTUAL_MFM_MARKERS.test(text);
}

function spansOverlap(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}

function isInsideLiteralSpan(
  start: number,
  end: number,
  spans: Span[],
  allowPlainUrl = false
): boolean {
  return spans.some((span) => {
    if (!spansOverlap({ start, end }, span)) return false;
    const inside = start > span.start || end < span.end;
    if (!inside) return false;
    return !(allowPlainUrl && span.kind === 'url' && span.enclosed !== true);
  });
}

function collectUrlSpans(
  text: string,
  nodes: MfmNode[],
  codeSpans: Span[]
): Span[] {
  const spans: Span[] = [];
  let cursor = 0;

  const findOutsideCode = (needle: string, start: number) => {
    let searchFrom = start;
    while (searchFrom <= text.length) {
      const index = text.indexOf(needle, searchFrom);
      if (index === -1) return -1;
      if (!isInsideLiteralSpan(index, index + needle.length, codeSpans)) {
        return index;
      }
      searchFrom = index + 1;
    }
    return -1;
  };

  const visit = (node: MfmNode) => {
    if (node.type === 'url') {
      const url = node.props.url;
      const index = findOutsideCode(url, cursor);
      if (index !== -1) {
        let start = index;
        let end = index + url.length;
        if (text[start - 1] === '<' && text[end] === '>') {
          start -= 1;
          end += 1;
        }
        spans.push({
          start,
          end,
          kind: 'url',
          enclosed: start !== index,
        });
        cursor = end;
      }
    } else if (node.type === 'link') {
      const linkDestination = `](${node.props.url})`;
      const index = findOutsideCode(linkDestination, cursor);
      if (index !== -1) {
        const end = index + linkDestination.length;
        spans.push({ start: index, end, kind: 'url', enclosed: true });
        cursor = end;
      }
    }

    for (const child of node.children ?? []) {
      visit(child);
    }
  };

  for (const node of nodes) {
    visit(node);
  }
  return spans;
}

function collectLiteralSpans(text: string, nodes: MfmNode[]): Span[] {
  const spans: Span[] = [];
  const pushSpan = (start: number, end: number) => {
    if (start < end) spans.push({ start, end, kind: 'code' });
  };

  for (const match of text.matchAll(/```[\s\S]*?```/g)) {
    pushSpan(match.index, match.index + match[0].length);
  }
  for (const match of text.matchAll(/`[^`\n]+`/g)) {
    const span = { start: match.index, end: match.index + match[0].length };
    if (!spans.some((existing) => spansOverlap(existing, span))) {
      spans.push({ ...span, kind: 'code' });
    }
  }
  spans.push(...collectUrlSpans(text, nodes, spans));
  return spans;
}

function isExactUrl(fragment: string): boolean {
  try {
    const nodes = parse(fragment);
    return (
      nodes.length === 1 &&
      nodes[0].type === 'url' &&
      nodes[0].props.url === fragment
    );
  } catch {
    return false;
  }
}

function hasUrlSentencePunctuation(text: string, end: number): boolean {
  const punctuation = text[end];
  if (punctuation !== '!' && punctuation !== '?' && punctuation !== ':') {
    return false;
  }
  const following = text[end + 1];
  return following == null || /[\s)\]}.,!?。、]/.test(following);
}

/**
 * URLやコードの内部など、MFMが展開されない領域を避けて部分文字列を置換します。
 * URLやコード全体と一致する出現箇所は、その構文自体を無効化できるよう置換します。
 */
export function replaceOutsideMfmLiterals(
  text: string,
  fragment: string,
  replacement: string
): string {
  if (fragment === '' || !text.includes(fragment)) {
    return text;
  }

  let nodes: MfmNode[];
  try {
    nodes = parse(text);
  } catch {
    return text.split(fragment).join(replacement);
  }

  const literalSpans = collectLiteralSpans(text, nodes);
  const urlFragment = isExactUrl(fragment);
  const replacementIndexes: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= text.length) {
    const index = text.indexOf(fragment, searchFrom);
    if (index === -1) break;
    const end = index + fragment.length;
    const allowPlainUrl = urlFragment && hasUrlSentencePunctuation(text, end);
    if (!isInsideLiteralSpan(index, end, literalSpans, allowPlainUrl)) {
      replacementIndexes.push(index);
    }
    searchFrom = end;
  }

  if (replacementIndexes.length === 0) {
    return text;
  }

  let result = '';
  let cursor = 0;
  for (const index of replacementIndexes) {
    result += text.slice(cursor, index) + replacement;
    cursor = index + fragment.length;
  }
  return result + text.slice(cursor);
}

/**
 * 指定した色でテキストを装飾します。
 * @param text 装飾するテキスト
 * @param colorCode カラーコード (例: ff0000)
 * @returns MFM装飾された文字列
 */
export function color(text: string, colorCode: string): string {
  return `$[fg.color=${colorCode} ${text}]`;
}

/**
 * テキストに背景色を指定します。
 * @param text 装飾するテキスト
 * @param colorCode カラーコード (例: ff0000)
 * @returns MFM装飾された文字列
 */
export function bgColor(text: string, colorCode: string): string {
  return `$[bg.color=${colorCode} ${text}]`;
}

/**
 * テキストを太字にします。
 * @param text 太字にするテキスト
 * @returns MFM装飾された文字列
 */
export function bold(text: string): string {
  return `**${text}**`;
}

/**
 * テキストを虹色アニメーションで表示します。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function rainbow(text: string, speed?: string): string {
  if (speed) {
    return `$[rainbow.speed=${speed} ${text}]`;
  }
  return `$[rainbow ${text}]`;
}

/**
 * テキストを反転させます。
 * @param text 装飾するテキスト
 * @param direction 反転方向 (v: 垂直, h: 水平, hv: 垂直および水平)  - optional
 * @returns MFM装飾された文字列
 */
export function flip(text: string, direction?: 'v' | 'h' | 'hv'): string {
  if (direction) {
    const directions = direction.split('').join(',');
    return `$[flip.${directions} ${text}]`;
  }
  return `$[flip ${text}]`;
}

/**
 * テキストを指定したフォントで表示します。
 * @param text 装飾するテキスト
 * @param fontName フォント名
 * @returns MFM装飾された文字列
 */
export function font(
  text: string,
  fontName: 'serif' | 'monospace' | 'cursive' | 'fantasy'
): string {
  return `$[font.${fontName} ${text}]`;
}

/**
 * テキストを指定したサイズで表示します。
 * @param text 装飾するテキスト
 * @param size サイズ (2, 3, 4など)
 * @returns MFM装飾された文字列
 */
export function size(text: string, size: 2 | 3 | 4): string {
  return `$[x${size} ${text}]`;
}

/**
 * テキストに動き(tada)を加えます。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function tada(text: string, speed?: string): string {
  if (speed) {
    return `$[tada.speed=${speed} ${text}]`;
  }
  return `$[tada ${text}]`;
}

/**
 * テキストに動き(spin)を加えます。
 * @param text 装飾するテキスト
 * @param options スピンのオプション (left, alternate, x, y, speedなど) - optional
 * @returns MFM装飾された文字列
 */
export function spin(
  text: string,
  options?: {
    direction?: 'left' | 'alternate';
    axis?: 'x' | 'y';
    speed?: string;
  }
): string {
  let tag = 'spin';
  if (options) {
    if (options.axis) tag += `.${options.axis}`;
    if (options.direction) tag += `.${options.direction}`;
    if (options.speed) tag += `.speed=${options.speed}`;
  }
  return `$[${tag} ${text}]`;
}

/**
 * テキストに動き(jump)を加えます。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function jump(text: string, speed?: string): string {
  if (speed) {
    return `$[jump.speed=${speed} ${text}]`;
  }
  return `$[jump ${text}]`;
}

/**
 * テキストに動き(bounce)を加えます。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function bounce(text: string, speed?: string): string {
  if (speed) {
    return `$[bounce.speed=${speed} ${text}]`;
  }
  return `$[bounce ${text}]`;
}

/**
 * テキストに動き(shake)を加えます。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function shake(text: string, speed?: string): string {
  if (speed) {
    return `$[shake.speed=${speed} ${text}]`;
  }
  return `$[shake ${text}]`;
}

/**
 * テキストに動き(jelly)を加えます。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function jelly(text: string, speed?: string): string {
  if (speed) {
    return `$[jelly.speed=${speed} ${text}]`;
  }
  return `$[jelly ${text}]`;
}

/**
 * テキストに動き(twitch)を加えます。
 * @param text 装飾するテキスト
 * @param speed アニメーション速度 (例: 5s) - optional
 * @returns MFM装飾された文字列
 */
export function twitch(text: string, speed?: string): string {
  if (speed) {
    return `$[twitch.speed=${speed} ${text}]`;
  }
  return `$[twitch ${text}]`;
}

/**
 * テキストにぼかし効果を加えます。
 * @param text 装飾するテキスト
 * @returns MFM装飾された文字列
 */
export function blur(text: string): string {
  return `$[blur ${text}]`;
}

/**
 * テキストをイタリックにします。
 * @param text イタリックにするテキスト
 * @returns MFM装飾された文字列
 */
export function italic(text: string): string {
  return `*${text}*`;
}

/**
 * テキストに打ち消し線を引きます。
 * @param text 打ち消し線を引くテキスト
 * @returns MFM装飾された文字列
 */
export function strike(text: string): string {
  return `~~${text}~~`;
}

/**
 * テキストを小さく表示します。
 * @param text 小さく表示するテキスト
 * @returns MFM装飾された文字列
 */
export function small(text: string): string {
  return `<small>${text}</small>`;
}

/**
 * テキストをルビ付きで表示します。
 * @param text 本文
 * @param rubyText ルビ
 * @returns MFM装飾された文字列
 */
export function ruby(text: string, rubyText: string): string {
  return `$[ruby ${text} ${rubyText}]`;
}

/**
 * テキストを指定した角度で回転させます。
 * @param text 装飾するテキスト
 * @param degrees 回転角度
 * @returns MFM装飾された文字列
 */
export function rotate(text: string, degrees: number): string {
  return `$[rotate.deg=${degrees} ${text}]`;
}

/**
 * テキストにキラキラ効果を加えます。
 * @param text 装飾するテキスト
 * @returns MFM装飾された文字列
 */
export function sparkle(text: string): string {
  return `$[sparkle ${text}]`;
}

/**
 * 内側のMFM構文を無効にします。
 * @param text 対象のテキスト
 * @returns MFM装飾された文字列
 */
export function plain(text: string): string {
  return `<plain>${text}</plain>`;
}
