import {
  ChannelGroupEntrySchema,
  DmPolicySchema,
  GroupPolicySchema,
  MarkdownConfigSchema,
  ReplyRuntimeConfigSchemaShape,
  ReplyToModeSchema,
  buildChannelConfigSchema,
  buildMultiAccountChannelSchema,
  requireOpenAllowFrom,
} from "openclaw/plugin-sdk/channel-config-schema";
import { createChannelConfigUiHints } from "openclaw/plugin-sdk/channel-core";
import type { ChannelConfigUiHint } from "openclaw/plugin-sdk/core";
import { z } from "zod";

const xmppChannelConfigUiHints = {
  "": {
    label: "XMPP",
    help: "XMPP (Jabber) channel: talk to your agent from any XMPP client such as Conversations, Gajim, Monal, Dino or Snikket.",
  },
  ...createChannelConfigUiHints({ channelLabel: "XMPP", dmPolicy: { channelKey: "xmpp" } }),
  jid: {
    label: "XMPP Address",
    help: "The bot's own account, for example bot@example.org. Create a dedicated account for the agent.",
  },
  password: {
    label: "XMPP Password",
    help: "Password for the bot account (sensitive). Prefer passwordFile or XMPP_PASSWORD.",
    sensitive: true,
  },
  passwordFile: {
    label: "XMPP Password File",
    help: "Path to a file that contains only the bot account password.",
  },
  service: {
    label: "XMPP Server",
    help: "Optional server address: xmpp://host:5222 (STARTTLS) or xmpps://host:5223 (direct TLS). Leave empty to use the JID's domain.",
  },
  resource: {
    label: "XMPP Resource",
    help: "Resource name the bot connects with (default: openclaw).",
  },
  allowPlaintext: {
    label: "Allow Unencrypted Connection",
    help: "Allow a connection without TLS to a server that is not on this machine. Off by default; loopback servers are always allowed.",
  },
  rooms: {
    label: "XMPP Rooms",
    help: "Group chat rooms (XEP-0045) to join on connect, for example team@conference.example.org.",
  },
  nick: {
    label: "XMPP Room Nickname",
    help: "Nickname the bot uses in rooms (default: the JID's local part). Mentions of this nickname wake the bot.",
  },
  media: {
    label: "XMPP Files and Voice Messages",
    help: "Receiving and sending files, including voice messages. On by default.",
  },
  "media.enabled": {
    label: "Receive and Send Files",
    help: "Download files people send and upload files the agent sends. Turn off to keep attachments as plain links.",
  },
  "media.maxBytes": {
    label: "Largest File (bytes)",
    help: "Largest file to download or upload. Default 20 MB, at most 100 MB.",
  },
  "media.privateHosts": {
    label: "Private File Servers",
    help: "Host names of file servers on your own network or this machine, for example upload.home.lan. Files on private addresses are refused unless the host is listed here.",
  },
  ...createChannelConfigUiHints({ channelLabel: "XMPP", configWrites: true }),
} satisfies Record<string, ChannelConfigUiHint>;

const XmppRoomEntrySchema = ChannelGroupEntrySchema.omit({ toolsBySender: true }).strict();

const XmppHealthMonitorSchema = z
  .object({
    enabled: z.boolean().optional(),
  })
  .strict()
  .optional();

const XmppMediaSchema = z
  .object({
    enabled: z.boolean().optional(),
    maxBytes: z.number().int().positive().optional(),
    privateHosts: z.array(z.string()).optional(),
  })
  .strict()
  .optional();

const XmppAccountSchemaBase = z
  .object({
    name: z.string().optional(),
    enabled: z.boolean().optional(),
    configWrites: z.boolean().optional(),
    healthMonitor: XmppHealthMonitorSchema,
    replyToMode: ReplyToModeSchema.optional(),
    dangerouslyAllowNameMatching: z.boolean().optional(),
    jid: z.string().optional(),
    password: z.string().optional(),
    passwordFile: z.string().optional(),
    service: z.string().optional(),
    resource: z.string().optional(),
    allowPlaintext: z.boolean().optional(),
    nick: z.string().optional(),
    dmPolicy: DmPolicySchema.optional().default("pairing"),
    allowFrom: z.array(z.union([z.string(), z.number()])).optional(),
    groupPolicy: GroupPolicySchema.optional().default("allowlist"),
    groupAllowFrom: z.array(z.union([z.string(), z.number()])).optional(),
    // toolsBySender is not enforced by this plugin yet, so it is rejected rather
    // than accepted and silently ignored.
    groups: z.record(z.string(), XmppRoomEntrySchema.optional()).optional(),
    rooms: z.array(z.string()).optional(),
    defaultTo: z.string().optional(),
    media: XmppMediaSchema,
    markdown: MarkdownConfigSchema,
    ...ReplyRuntimeConfigSchemaShape,
  })
  .strict();

export type XmppAccountConfigInput = z.input<typeof XmppAccountSchemaBase>;

const XmppConfigSchema = buildMultiAccountChannelSchema(XmppAccountSchemaBase, {
  optionalAccount: true,
  refine: (value, ctx) => {
    requireOpenAllowFrom({
      policy: value.dmPolicy,
      allowFrom: value.allowFrom,
      ctx,
      path: ["allowFrom"],
      message: 'channels.xmpp.dmPolicy="open" requires channels.xmpp.allowFrom to include "*"',
    });
  },
});

export const XmppChannelConfigSchema = buildChannelConfigSchema(XmppConfigSchema, {
  uiHints: xmppChannelConfigUiHints,
});
