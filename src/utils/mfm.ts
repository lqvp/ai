import { type MfmNode, parse } from 'mfm-js';

type MfmStructure = Array<[string, MfmStructure]>;
type Span = { start: number; end: number };

function normalizeMfmStructure(nodes: MfmNode[]): MfmStructure {
  const normalized: MfmStructure = [];
  for (const node of nodes) {
    const type = node.type === 'unicodeEmoji' ? 'text' : node.type;
    if (type === 'text') {
      if (normalized.at(-1)?.[0] !== 'text') {
        normalized.push(['text', []]);
      }
      continue;
    }
    let typeKey: string = type;
    if (node.type === 'mention') {
      typeKey = `${type}:${node.props.acct}`;
    } else if (node.type === 'hashtag') {
      typeKey = `${type}:${node.props.hashtag}`;
    } else if (node.type === 'url') {
      typeKey = `${type}:${node.props.url}`;
    }
    normalized.push([typeKey, normalizeMfmStructure(node.children ?? [])]);
  }
  return normalized;
}

function mfmStructureKey(text: string): string | null {
  try {
    return JSON.stringify(normalizeMfmStructure(parse(text)));
  } catch {
    return null;
  }
}

function spansOverlap(a: Span, b: Span): boolean {
  return a.start < b.end && b.start < a.end;
}

function collectUrlSpans(text: string, nodes: MfmNode[]): Span[] {
  const spans: Span[] = [];
  let cursor = 0;

  const visit = (node: MfmNode) => {
    if (node.type === 'url') {
      const url = node.props.url;
      const index = text.indexOf(url, cursor);
      if (index !== -1) {
        let start = index;
        let end = index + url.length;
        if (text[start - 1] === '<' && text[end] === '>') {
          start -= 1;
          end += 1;
        }
        spans.push({ start, end });
        cursor = end;
      }
    } else if (node.type === 'link') {
      const linkDestination = `](${node.props.url})`;
      const index = text.indexOf(linkDestination, cursor);
      if (index !== -1) {
        const end = index + linkDestination.length;
        spans.push({ start: index, end });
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
    if (start < end) spans.push({ start, end });
  };

  for (const match of text.matchAll(/```[\s\S]*?```/g)) {
    pushSpan(match.index, match.index + match[0].length);
  }
  for (const match of text.matchAll(/`[^`\n]+`/g)) {
    const span = { start: match.index, end: match.index + match[0].length };
    if (!spans.some((existing) => spansOverlap(existing, span))) {
      spans.push(span);
    }
  }
  spans.push(...collectUrlSpans(text, nodes));
  return spans;
}

function isInsideLiteralSpan(
  start: number,
  end: number,
  spans: Span[]
): boolean {
  return spans.some((span) => {
    if (!spansOverlap({ start, end }, span)) return false;
    return start > span.start || end < span.end;
  });
}

/**
 * 周囲の文脈と結び付いてMFM構文を作る部分文字列だけを置換します。
 * URLやコードの内部など、MFMが展開されない領域の一部分は置換しません。
 * Unicode絵文字は装飾構文ではなく通常の文字として扱います。
 */
export function replaceMfmActiveFragments(
  text: string,
  fragment: string,
  replacement: string
): string {
  if (fragment === '' || !text.includes(fragment)) {
    return text;
  }

  const originalKey = mfmStructureKey(text);
  if (originalKey == null) {
    return text.split(fragment).join(replacement);
  }

  const literalSpans = collectLiteralSpans(text, parse(text));
  const activeIndexes: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= text.length) {
    const index = text.indexOf(fragment, searchFrom);
    if (index === -1) break;

    const end = index + fragment.length;
    if (!isInsideLiteralSpan(index, end, literalSpans)) {
      const neutralized = `${text.slice(0, index)}\0${text.slice(end)}`;
      const neutralizedKey = mfmStructureKey(neutralized);
      if (neutralizedKey == null || neutralizedKey !== originalKey) {
        activeIndexes.push(index);
      }
    }
    searchFrom = end;
  }

  if (activeIndexes.length === 0) {
    return text;
  }

  let result = '';
  let cursor = 0;
  for (const index of activeIndexes) {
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
