export type LeadingMention = {
  username: string;
  host: string | null;
};

export type LeadingMentions = {
  mentions: LeadingMention[];
  body: string;
};

const LEADING_MENTION_PATTERN =
  /^@([A-Za-z0-9_]+)(?:@([A-Za-z0-9][A-Za-z0-9.-]*))?/;

/** ノート先頭の連続したメンション群と、それを除いた本文を返す。 */
export function extractLeadingMentions(text: string): LeadingMentions {
  const mentions: LeadingMention[] = [];
  let rest = text.trimStart();

  while (true) {
    const match = LEADING_MENTION_PATTERN.exec(rest);
    if (!match) break;
    mentions.push({ username: match[1], host: match[2] ?? null });
    rest = rest.slice(match[0].length).trimStart();
  }

  return { mentions, body: rest };
}

/** 先頭メンション群の中に指定アカウントへのメンションがあるか判定する。 */
export function hasLeadingMentionOf(
  text: string,
  username: string,
  localHost: string
): boolean {
  const normalizedUsername = username.toLowerCase();
  const normalizedLocalHost = localHost.toLowerCase();
  return extractLeadingMentions(text).mentions.some(
    (mention) =>
      mention.username.toLowerCase() === normalizedUsername &&
      (mention.host == null ||
        mention.host.toLowerCase() === normalizedLocalHost)
  );
}

/** 先頭メンション群から指定アカウントだけを除き、他のメンションは本文側へ残す。 */
export function removeLeadingMentionsOf(
  text: string,
  username: string,
  localHost: string
): string {
  const parsed = extractLeadingMentions(text);
  const normalizedUsername = username.toLowerCase();
  const normalizedLocalHost = localHost.toLowerCase();
  const remaining = parsed.mentions
    .filter(
      (mention) =>
        !(
          mention.username.toLowerCase() === normalizedUsername &&
          (mention.host == null ||
            mention.host.toLowerCase() === normalizedLocalHost)
        )
    )
    .map(
      (mention) =>
        `@${mention.username}${mention.host ? `@${mention.host}` : ''}`
    );
  return [...remaining, parsed.body].filter(Boolean).join(' ').trim();
}
