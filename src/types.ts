import type { BaseProbeResult } from "openclaw/plugin-sdk/channel-contract";
import type { OpenClawConfig } from "openclaw/plugin-sdk/config-contracts";
import type { XmppAccountConfigInput } from "./config-schema.js";

export type XmppRoomConfig = NonNullable<NonNullable<XmppAccountConfigInput["groups"]>[string]>;
export type XmppAccountConfig = Omit<XmppAccountConfigInput, "groups"> & {
  defaultTo?: string;
  groups?: Record<string, XmppRoomConfig>;
};

type XmppConfig = XmppAccountConfig & {
  accounts?: Record<string, XmppAccountConfig>;
  defaultAccount?: string;
};

export type CoreConfig = OpenClawConfig & {
  channels?: OpenClawConfig["channels"] & {
    xmpp?: XmppConfig;
  };
};

export type XmppInboundMessage = {
  messageId: string;
  /** Conversation peer: sender bare JID for direct chats, `room:<room-jid>` for rooms. */
  target: string;
  /** Bare JID of the room, for room messages. */
  roomJid?: string;
  /** Sender's bare JID. For rooms this is only known when the room exposes real JIDs. */
  senderJid?: string;
  /** Display name: the occupant nickname in rooms, the bare JID in direct chats. */
  senderName: string;
  text: string;
  timestamp: number;
  isGroup: boolean;
  /** Stanza id from the sender, used for replies (XEP-0461) and receipts. */
  stanzaId?: string;
  /** Links the sender attached as files (XEP-0066), before any policy check. */
  attachmentUrls?: string[];
};

export type XmppProbe = BaseProbeResult<string> & {
  jid: string;
  service?: string;
  encrypted?: boolean;
  latencyMs?: number;
};
