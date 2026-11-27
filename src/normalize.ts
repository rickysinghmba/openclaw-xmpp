import { buildChannelOutboundSessionRoute } from "openclaw/plugin-sdk/channel-core";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";

/** Prefix that marks a multi-user chat (XEP-0045) room target. */
export const ROOM_PREFIX = "room:";

// Local part and domain of a bare JID. Resources are dropped: replies go to the
// bare JID so the server routes them to whichever client the person is using.
const LOCALPART = String.raw`[^\s"&'/:<>@]+`;
const DOMAINPART = String.raw`[^\s"&'/:<>@]+`;
const BARE_JID_PATTERN = new RegExp(`^${LOCALPART}@${DOMAINPART}$`, "u");
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/u;

export type XmppTarget = { kind: "direct" | "group"; jid: string };

/** Lowercases and strips the resource from a JID. Returns "" when it is not a bare user JID. */
export function toBareJid(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed || CONTROL_CHARS.test(trimmed)) {
    return "";
  }
  const withoutResource = trimmed.split("/", 1)[0] ?? "";
  const bare = withoutResource.toLowerCase();
  return BARE_JID_PATTERN.test(bare) ? bare : "";
}

/** Resource part of a full JID (the nickname for MUC occupants), or "". */
export function resourceOf(raw: string): string {
  const index = raw.indexOf("/");
  return index === -1 ? "" : raw.slice(index + 1);
}

function stripPrefix(value: string, prefix: string): string | undefined {
  return value.toLowerCase().startsWith(prefix) ? value.slice(prefix.length).trim() : undefined;
}

/**
 * Parses an OpenClaw delivery target.
 *
 * Direct: `user@example.org`, `xmpp:user@example.org`, `user:user@example.org`.
 * Room: `room:team@conference.example.org`, `channel:team@conference.example.org`,
 * `group:team@conference.example.org`, or an XMPP URI with `?join`.
 */
export function parseXmppTarget(raw: string): XmppTarget | undefined {
  let value = raw.trim();
  if (!value) {
    return undefined;
  }
  let kind: XmppTarget["kind"] = "direct";
  const xmppUri = stripPrefix(value, "xmpp:");
  if (xmppUri !== undefined) {
    value = xmppUri.replace(/^\/\//, "");
    const query = value.indexOf("?");
    if (query !== -1) {
      if (/^join\b/i.test(value.slice(query + 1))) {
        kind = "group";
      }
      value = value.slice(0, query);
    }
  }
  for (const prefix of [ROOM_PREFIX, "channel:", "group:", "muc:"]) {
    const rest = stripPrefix(value, prefix);
    if (rest !== undefined) {
      kind = "group";
      value = rest;
      break;
    }
  }
  const userRest = stripPrefix(value, "user:");
  if (userRest !== undefined) {
    value = userRest;
  }
  const jid = toBareJid(value);
  return jid ? { kind, jid } : undefined;
}

export function formatXmppTarget(target: XmppTarget): string {
  return target.kind === "group" ? `${ROOM_PREFIX}${target.jid}` : target.jid;
}

export function normalizeXmppMessagingTarget(raw: string): string | undefined {
  const target = parseXmppTarget(raw);
  return target ? formatXmppTarget(target) : undefined;
}

export function isRoomTarget(target: string): boolean {
  return target.toLowerCase().startsWith(ROOM_PREFIX);
}

export function looksLikeXmppTargetId(raw: string): boolean {
  return parseXmppTarget(raw) !== undefined;
}

/** Allowlist entries are bare JIDs, optionally prefixed with `xmpp:` or `user:`; `*` is a wildcard. */
export function normalizeXmppAllowEntry(raw: string | number): string {
  const value = String(raw).trim();
  if (!value) {
    return "";
  }
  if (value === "*") {
    return "*";
  }
  const target = parseXmppTarget(value);
  return target?.kind === "direct" ? target.jid : "";
}

/** Room keys in `groups` and `rooms` are bare room JIDs; `*` is a wildcard. */
export function normalizeXmppRoomEntry(raw: string): string | null {
  const value = raw.trim();
  if (!value) {
    return null;
  }
  if (value === "*") {
    return "*";
  }
  const target = parseXmppTarget(value.toLowerCase().startsWith(ROOM_PREFIX) ? value : `${ROOM_PREFIX}${value}`);
  return target ? target.jid : null;
}

export function resolveXmppOutboundSessionRoute(params: {
  cfg: OpenClawConfig;
  agentId: string;
  accountId?: string | null;
  target: string;
}) {
  const target = parseXmppTarget(params.target);
  if (!target) {
    return null;
  }
  const formatted = formatXmppTarget(target);
  return buildChannelOutboundSessionRoute({
    cfg: params.cfg,
    agentId: params.agentId,
    channel: "xmpp",
    accountId: params.accountId,
    // Bare JIDs (and room JIDs) are server-assigned and stable, so the target is
    // the same peer identity inbound delivery uses.
    recipientSessionExact: true,
    peer: { kind: target.kind, id: target.kind === "group" ? formatted : target.jid },
    chatType: target.kind,
    from: `xmpp:${formatted}`,
    to: formatted,
  });
}
