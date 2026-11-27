import { sanitizeForPlainText } from "openclaw/plugin-sdk/channel-outbound";
import {
  chunkTextForOutbound,
  sanitizeAssistantVisibleText,
} from "openclaw/plugin-sdk/text-chunking";

export function sanitizeXmppAssistantText(text: string): string {
  return sanitizeForPlainText(sanitizeAssistantVisibleText(text));
}

export const xmppOutboundBaseAdapter = {
  deliveryMode: "direct" as const,
  chunker: chunkTextForOutbound,
  chunkerMode: "markdown" as const,
  // XMPP has no hard body limit, but servers commonly cap stanzas around
  // 10-256 KB and clients render long messages poorly. Split well below that.
  textChunkLimit: 4000,
  // Run the canonical delivery sanitizer first so internal tool traces are
  // dropped before plain-text formatting.
  sanitizeText: ({ text }: { text: string }) => sanitizeXmppAssistantText(text),
};
