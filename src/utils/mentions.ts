export type LeadingMention = {
  username: string;
  host: string | null;
};

export type LeadingMentions = {
  mentions: LeadingMention[];
  body: string;
};

type ScannedLeadingMention = LeadingMention & {
  start: number;
  end: number;
  trailingEnd: number;
};

const LEADING_MENTION_PATTERN =
  /^@([A-Za-z0-9_]+)(?:@([A-Za-z0-9][A-Za-z0-9.-]*))?/;

function isWhitespace(char: string | undefined): boolean {
  return char != null && /\s/.test(char);
}

function scanLeadingMentions(text: string): ScannedLeadingMention[] {
  const mentions: ScannedLeadingMention[] = [];
  let position = 0;
  while (isWhitespace(text[position])) position += 1;

  while (position < text.length) {
    const match = LEADING_MENTION_PATTERN.exec(text.slice(position));
    if (!match) break;
    const start = position;
    const end = start + match[0].length;
    let trailingEnd = end;
    while (isWhitespace(text[trailingEnd])) trailingEnd += 1;
    mentions.push({
      username: match[1],
      host: match[2] ?? null,
      start,
      end,
      trailingEnd,
    });
    position = trailingEnd;
  }

  return mentions;
}

function bodyAfterLeadingMentions(
  text: string,
  mentions: ScannedLeadingMention[]
): string {
  const last = mentions.at(-1);
  return last == null
    ? text.trimStart()
    : text.slice(last.trailingEnd).trimStart();
}

function isMentionOf(
  mention: LeadingMention,
  username: string,
  localHost: string
): boolean {
  return (
    mention.username.toLowerCase() === username.toLowerCase() &&
    (mention.host == null ||
      mention.host.toLowerCase() === localHost.toLowerCase())
  );
}

/** ノート先頭の連続したメンション群と、それを除いた本文を返す。 */
export function extractLeadingMentions(text: string): LeadingMentions {
  const mentions = scanLeadingMentions(text);
  return {
    mentions: mentions.map(({ username, host }) => ({ username, host })),
    body: bodyAfterLeadingMentions(text, mentions),
  };
}

/** 先頭メンション群の中に指定アカウントへのメンションがあるか判定する。 */
export function hasLeadingMentionOf(
  text: string,
  username: string,
  localHost: string
): boolean {
  return extractLeadingMentions(text).mentions.some((mention) =>
    isMentionOf(mention, username, localHost)
  );
}

/** 先頭メンション群から指定アカウントだけを除き、他のメンションは本文側へ残す。 */
export function removeLeadingMentionsOf(
  text: string,
  username: string,
  localHost: string
): string {
  const mentions = scanLeadingMentions(text);
  const removable = mentions.filter((mention) =>
    isMentionOf(mention, username, localHost)
  );
  if (removable.length === 0) return text.trim();

  let result = '';
  let cursor = 0;
  for (const mention of removable) {
    result += text.slice(cursor, mention.start);
    cursor = mention.trailingEnd;
  }
  result += text.slice(cursor);
  return result.trim();
}
