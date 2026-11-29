import { randomUUID } from "node:crypto";
import { parse as parseXml, type Element } from "ltx";
import {
  createChannelIngressError,
  createChannelIngressMonitor,
  type ChannelIngressMonitorDeliveryResult,
  type ChannelIngressMonitorLifecycle,
} from "openclaw/plugin-sdk/channel-outbound";
import type { RuntimeEnv } from "openclaw/plugin-sdk/runtime-env";
import { NS } from "./ns.js";
import { ROOM_PREFIX, resourceOf, toBareJid } from "./normalize.js";
import { getXmppRuntime } from "./runtime.js";
import type { XmppInboundMessage } from "./types.js";

const XMPP_INGRESS_PAYLOAD_VERSION = 1;
const XMPP_INGRESS_POLL_INTERVAL_MS = 1_000;
/** Bodies longer than this are cut before they reach the agent. */
export const XMPP_MAX_BODY_CHARS = 16_000;

type XmppIngressPayload = {
  version: 1;
  eventId: string;
  receivedAt: number;
  connectionEpoch: string;
  /** Full JID the bot was bound to when the stanza arrived. */
  connectedJid: string;
  /** Room nickname the bot used when the stanza arrived (to drop our own room echoes). */
  connectedNick: string;
  occupantJid?: string;
  stanzaXml: string;
};

type XmppIngressBody = Omit<XmppIngressPayload, "version">;

export type XmppIngressLifecycle = Omit<ChannelIngressMonitorLifecycle, "admission">;

type XmppIngressDispatch = (
  message: XmppInboundMessage,
  lifecycle: XmppIngressLifecycle,
  context: { connectedJid: string; connectionEpoch: string },
) => Promise<ChannelIngressMonitorDeliveryResult | void> | ChannelIngressMonitorDeliveryResult | void;

const XmppIngressPayloadError = createChannelIngressError("XmppIngressPayloadError");

/** Result of reading a stanza: a message to deliver, or a reason to drop it quietly. */
export type XmppStanzaProjection =
  | { kind: "message"; laneKey: string; message: Omit<XmppInboundMessage, "messageId" | "timestamp"> }
  | { kind: "ignore"; reason: string };

function bodyText(stanza: Element): string {
  let text = stanza.getChildText("body") ?? "";
  // Out-of-band attachments (XEP-0066): include the link so the agent can see it.
  for (const oob of stanza.getChildren("x", NS.oob)) {
    const url = oob.getChildText("url")?.trim();
    if (url && !text.includes(url)) {
      text = text ? `${text}\n${url}` : url;
    }
  }
  if (text.length > XMPP_MAX_BODY_CHARS) {
    text = `${text.slice(0, XMPP_MAX_BODY_CHARS)}\n[message truncated]`;
  }
  return text;
}

/** Links attached as files (XEP-0066 out-of-band data), in stanza order. */
function attachmentUrls(stanza: Element): string[] {
  const urls: string[] = [];
  for (const oob of stanza.getChildren("x", NS.oob)) {
    const url = oob.getChildText("url")?.trim();
    if (url && !urls.includes(url)) {
      urls.push(url);
    }
  }
  return urls;
}

function serverStanzaId(stanza: Element, by: string): string | undefined {
  for (const child of stanza.getChildren("stanza-id", NS.stanzaId)) {
    if (toBareJid(String(child.attrs.by ?? "")) === by || String(child.attrs.by ?? "").toLowerCase() === by) {
      const id = String(child.attrs.id ?? "").trim();
      if (id) {
        return id;
      }
    }
  }
  return undefined;
}

/**
 * Reads a message stanza. Pure: everything it needs travels in the payload, so a
 * queued row projects the same way after a restart.
 */
export function projectXmppStanza(params: {
  stanzaXml: string;
  connectedJid: string;
  connectedNick: string;
  occupantJid?: string;
}): XmppStanzaProjection {
  let stanza: Element;
  try {
    stanza = parseXml(params.stanzaXml) as Element;
  } catch {
    throw new XmppIngressPayloadError("XMPP ingress row does not contain valid XML.");
  }
  if (!stanza.is("message")) {
    throw new XmppIngressPayloadError("XMPP ingress row is not a message stanza.");
  }
  const type = String(stanza.attrs.type ?? "normal");
  const from = String(stanza.attrs.from ?? "");
  const fromBare = toBareJid(from);
  const ownBare = toBareJid(params.connectedJid);
  const text = bodyText(stanza);
  if (!text.trim()) {
    return { kind: "ignore", reason: "empty body" };
  }
  const attachments = attachmentUrls(stanza);
  const attachmentFields = attachments.length > 0 ? { attachmentUrls: attachments } : {};

  if (type === "groupchat") {
    // Room messages come from room@service/nick. The bare room JID may contain a
    // domain-only service, so read it from the raw attribute rather than toBareJid.
    const slash = from.indexOf("/");
    const room = (slash === -1 ? from : from.slice(0, slash)).toLowerCase();
    const nick = resourceOf(from);
    if (!room.includes("@")) {
      return { kind: "ignore", reason: "groupchat from a non-room address" };
    }
    if (!nick) {
      return { kind: "ignore", reason: "room system message" };
    }
    if (nick === params.connectedNick) {
      return { kind: "ignore", reason: "own room echo" };
    }
    if (stanza.getChild("delay", NS.delay)) {
      return { kind: "ignore", reason: "room history" };
    }
    const target = `${ROOM_PREFIX}${room}`;
    return {
      kind: "message",
      laneKey: `group:${room}`,
      message: {
        target,
        roomJid: room,
        ...(params.occupantJid ? { senderJid: params.occupantJid } : {}),
        senderName: nick,
        text,
        isGroup: true,
        stanzaId: serverStanzaId(stanza, room) ?? (String(stanza.attrs.id ?? "") || undefined),
        ...attachmentFields,
      },
    };
  }

  if (type !== "chat" && type !== "normal") {
    return { kind: "ignore", reason: `message type ${type}` };
  }
  if (!fromBare) {
    return { kind: "ignore", reason: "sender is not a user address" };
  }
  if (fromBare === ownBare) {
    return { kind: "ignore", reason: "own message" };
  }
  // A private message through a room arrives as chat from room@service/nick and
  // carries a muc#user marker. The real sender is unknown, so it is not a DM.
  if (stanza.getChild("x", NS.mucUser)) {
    return { kind: "ignore", reason: "private room message" };
  }
  return {
    kind: "message",
    laneKey: `direct:${fromBare}`,
    message: {
      target: fromBare,
      senderJid: fromBare,
      senderName: fromBare,
      text,
      isGroup: false,
      stanzaId: String(stanza.attrs.id ?? "") || undefined,
      ...attachmentFields,
    },
  };
}

type XmppIngressRaw = {
  body: XmppIngressBody;
  claimedProjection?: XmppStanzaProjection;
};

function decodeXmppIngressPayload(payload: unknown, claimedId: string): { version: unknown; body: XmppIngressBody } {
  const candidate = payload as Partial<XmppIngressPayload> | null;
  if (
    !candidate ||
    typeof candidate !== "object" ||
    Array.isArray(candidate) ||
    typeof candidate.eventId !== "string" ||
    !Number.isSafeInteger(candidate.receivedAt) ||
    (candidate.receivedAt ?? 0) <= 0 ||
    typeof candidate.connectionEpoch !== "string" ||
    !candidate.connectionEpoch.trim() ||
    typeof candidate.connectedJid !== "string" ||
    !candidate.connectedJid.trim() ||
    typeof candidate.connectedNick !== "string" ||
    typeof candidate.stanzaXml !== "string" ||
    (candidate.occupantJid !== undefined && typeof candidate.occupantJid !== "string")
  ) {
    throw new XmppIngressPayloadError(`XMPP ingress row ${claimedId} has invalid metadata.`);
  }
  return {
    version: candidate.version,
    body: {
      eventId: candidate.eventId,
      receivedAt: candidate.receivedAt as number,
      connectionEpoch: candidate.connectionEpoch,
      connectedJid: candidate.connectedJid,
      connectedNick: candidate.connectedNick,
      ...(candidate.occupantJid ? { occupantJid: candidate.occupantJid } : {}),
      stanzaXml: candidate.stanzaXml,
    },
  };
}

function inspectXmppIngress(raw: XmppIngressRaw, phase: "admission" | "claim"): { eventId: string; laneKey: string } {
  try {
    const projection = projectXmppStanza(raw.body);
    if (phase === "claim") {
      raw.claimedProjection = projection;
    }
    const laneKey = projection.kind === "message" ? projection.laneKey : `ignored:${raw.body.eventId}`;
    return { eventId: raw.body.eventId, laneKey };
  } catch (error) {
    if (phase === "admission" && error instanceof XmppIngressPayloadError) {
      // A rejected stanza cannot be fetched again; keep it for claim-side dead-lettering.
      return { eventId: raw.body.eventId, laneKey: `invalid:${raw.body.eventId}` };
    }
    throw error;
  }
}

function resolveXmppIngressNonRetryableFailure(error: unknown) {
  return error instanceof XmppIngressPayloadError ? { reason: "invalid-event", message: error.message } : null;
}

/**
 * Event id for the durable queue. Server-assigned stanza ids (XEP-0359) are
 * unique per archive, so a message redelivered after a reconnect (for example
 * from offline storage) is recognised as the same event.
 */
export function resolveXmppEventId(stanzaXml: string, connectedJid: string, fallback: () => string): string {
  try {
    const stanza = parseXml(stanzaXml) as Element;
    const type = String(stanza.attrs.type ?? "normal");
    const from = String(stanza.attrs.from ?? "");
    const archive = type === "groupchat" ? from.split("/", 1)[0]?.toLowerCase() ?? "" : toBareJid(connectedJid);
    const id = archive ? serverStanzaId(stanza, archive) : undefined;
    if (archive && id) {
      return `sid:${archive}:${id}`;
    }
  } catch {
    // Fall through to a local id; the claim step dead-letters unparsable rows.
  }
  return fallback();
}

export type XmppIngressMonitor = ReturnType<typeof createXmppIngressMonitor>;

export function createXmppIngressMonitor(options: {
  accountId: string;
  dispatch: XmppIngressDispatch;
  runtime: Pick<RuntimeEnv, "error" | "log">;
}) {
  const monitor = createChannelIngressMonitor<XmppIngressRaw, XmppIngressBody, XmppIngressPayload>({
    queue: () =>
      getXmppRuntime().state.openChannelIngressQueue<XmppIngressPayload>({
        accountId: options.accountId,
      }),
    inspect: (raw, context) => inspectXmppIngress(raw, context.phase),
    payload: {
      version: XMPP_INGRESS_PAYLOAD_VERSION,
      serialize: (raw) => raw.body,
      deserialize: (body) => ({ body }),
      encode: ({ body }) => ({ version: XMPP_INGRESS_PAYLOAD_VERSION, ...body }),
      decode: (payload, { claim }) => decodeXmppIngressPayload(payload, claim.id),
      createClaimError: (_kind, claim) =>
        new XmppIngressPayloadError(`XMPP ingress row ${claim.id} has invalid metadata.`),
    },
    deliver: (raw, lifecycle, claim) => {
      // Claim inspection fills this on the same transient object right before delivery.
      const projection = raw.claimedProjection!;
      if (projection.kind === "ignore") {
        return { kind: "completed" };
      }
      const message: XmppInboundMessage = {
        ...projection.message,
        messageId: claim.id,
        timestamp: raw.body.receivedAt,
      };
      return options.dispatch(message, lifecycle, {
        connectedJid: raw.body.connectedJid.trim(),
        connectionEpoch: raw.body.connectionEpoch.trim(),
      });
    },
    pollIntervalMs: XMPP_INGRESS_POLL_INTERVAL_MS,
    retention: {
      completedMaxEntries: 1_000,
      failedMaxEntries: 1_000,
    },
    drain: {
      resolveNonRetryableFailure: resolveXmppIngressNonRetryableFailure,
      onLog: (message) => options.runtime.log?.(`xmpp ${message}`),
    },
    createStoppedError: () => new Error("XMPP ingress is stopped."),
    onError: (error) => options.runtime.error?.(`xmpp ingress drain failed: ${String(error)}`),
  });

  return {
    openConnection: (connectionEpoch: string = randomUUID()) => {
      const epoch = connectionEpoch.trim();
      if (!epoch) {
        throw new Error("XMPP ingress connection epoch is required.");
      }
      let sequence = 0;
      return {
        connectionEpoch: epoch,
        accept: (event: { stanzaXml: string; connectedJid: string; connectedNick: string; occupantJid?: string }) => {
          if (monitor.isStopped()) {
            return Promise.reject(new Error("XMPP ingress is stopped."));
          }
          const connectedJid = event.connectedJid.trim();
          if (!connectedJid) {
            return Promise.reject(new Error("XMPP ingress connected JID is required."));
          }
          sequence += 1;
          const localId = `local:${epoch}:${String(sequence).padStart(12, "0")}`;
          const eventId = resolveXmppEventId(event.stanzaXml, connectedJid, () => localId);
          const receivedAt = Date.now();
          return monitor
            .admit(
              {
                body: {
                  eventId,
                  stanzaXml: event.stanzaXml,
                  receivedAt,
                  connectionEpoch: epoch,
                  connectedJid,
                  connectedNick: event.connectedNick,
                  ...(event.occupantJid ? { occupantJid: event.occupantJid } : {}),
                },
              },
              { receivedAt },
            )
            .then(() => undefined);
        },
      };
    },
    start: monitor.start,
    pause: monitor.pause,
    stop: monitor.stop,
    waitForIdle: monitor.waitForIdle,
  };
}
