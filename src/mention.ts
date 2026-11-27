function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Matches the bot's room nickname as a whole word, optionally followed by ":" or ",". */
export function buildNickMentionRegex(nick: string): RegExp | null {
  const trimmed = nick.trim();
  if (!trimmed) {
    return null;
  }
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(trimmed)}(?![\\p{L}\\p{N}_])[:,]?`, "iu");
}
