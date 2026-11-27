import { defineStableChannelIngressIdentity } from "openclaw/plugin-sdk/channel-ingress-runtime";
import { normalizeLowercaseStringOrEmpty } from "openclaw/plugin-sdk/string-coerce-runtime";
import { normalizeXmppAllowEntry } from "./normalize.js";
import type { XmppInboundMessage } from "./types.js";

const XMPP_NICK_KIND = "plugin:xmpp-room-nick" as const;
const NICK_PREFIX = "nick:";

function normalizeJidEntry(value: string): string | null {
  const normalized = normalizeXmppAllowEntry(value);
  return normalized && normalized !== "*" ? normalized : null;
}

/** Room nickname entries are written `nick:<name>` and only match with dangerouslyAllowNameMatching. */
function normalizeNickEntry(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed.toLowerCase().startsWith(NICK_PREFIX)) {
    return null;
  }
  const nick = normalizeLowercaseStringOrEmpty(trimmed.slice(NICK_PREFIX.length));
  return nick ? nick : null;
}

export const xmppIngressIdentity = defineStableChannelIngressIdentity({
  key: "xmpp-jid",
  // The sender's server stamps the bare JID (authenticated with SASL for local
  // users, with server-to-server authentication for remote domains). That is a
  // vouched claim rather than an exact binding this plugin can verify itself.
  authentication: "asserted",
  normalizeEntry: normalizeJidEntry,
  normalizeSubject: normalizeLowercaseStringOrEmpty,
  sensitivity: "pii",
  aliases: [
    {
      key: "xmpp-room-nick",
      kind: XMPP_NICK_KIND,
      normalizeEntry: normalizeNickEntry,
      normalizeSubject: normalizeLowercaseStringOrEmpty,
      authentication: "mutable",
      sensitivity: "pii",
    },
  ],
  isWildcardEntry: (entry) => normalizeXmppAllowEntry(entry) === "*",
  resolveEntryId: ({ entryIndex, fieldKey }) =>
    `xmpp-entry-${entryIndex + 1}:${fieldKey === "xmpp-room-nick" ? "nick" : "jid"}`,
});

export function createXmppIngressSubject(message: XmppInboundMessage) {
  const jid = normalizeLowercaseStringOrEmpty(message.senderJid);
  const nick = message.isGroup ? normalizeLowercaseStringOrEmpty(message.senderName) : "";
  return {
    // Anonymous rooms hide real JIDs; then only the (mutable) nickname is known.
    stableId: jid || (nick ? `${NICK_PREFIX}${nick}` : ""),
    aliases: {
      "xmpp-room-nick": nick || undefined,
    },
  };
}
