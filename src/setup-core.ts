import {
  defineChannelSetupContract,
  type ChannelSetupAdapter,
  type ChannelSetupInput,
} from "openclaw/plugin-sdk/channel-setup";
import { normalizeAccountId } from "openclaw/plugin-sdk/routing";
import {
  applyAccountNameToChannelSection,
  createSetupInputPresenceValidator,
  patchScopedAccountConfig,
} from "openclaw/plugin-sdk/setup";
import { validateService } from "./net-utils.js";
import { normalizeXmppRoomEntry, toBareJid } from "./normalize.js";
import type { CoreConfig, XmppAccountConfig } from "./types.js";

const channel = "xmpp" as const;

const validateXmppRequiredSetupInput = createSetupInputPresenceValidator({
  whenNotUseEnv: [{ someOf: ["jid"], message: "XMPP requires jid (the bot's address, e.g. bot@example.org)." }],
});

type XmppSetupInput = ChannelSetupInput & {
  jid?: string;
  password?: string;
  service?: string;
  rooms?: string[];
  nick?: string;
};

function validateXmppInput(input: ChannelSetupInput): string | null {
  const setupInput = input as XmppSetupInput;
  if (setupInput.jid?.trim() && !toBareJid(setupInput.jid)) {
    return "XMPP jid must look like bot@example.org.";
  }
  try {
    validateService(setupInput.service?.trim() || undefined);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  for (const room of setupInput.rooms ?? []) {
    if (!normalizeXmppRoomEntry(room)) {
      return `XMPP room "${room}" must look like team@conference.example.org.`;
    }
  }
  return null;
}

export const xmppSetupAdapter: ChannelSetupAdapter = {
  singleAccountKeysToMove: ["password"],
  resolveAccountId: ({ accountId }) => normalizeAccountId(accountId),
  applyAccountName: ({ cfg, accountId, name }) =>
    applyAccountNameToChannelSection({ cfg, channelKey: channel, accountId, name }),
  validateInput: (params) => validateXmppRequiredSetupInput(params) ?? validateXmppInput(params.input),
  applyAccountConfig: ({ cfg, accountId, input }) => {
    const setupInput = input as XmppSetupInput;
    const namedConfig = applyAccountNameToChannelSection({
      cfg,
      channelKey: channel,
      accountId,
      name: setupInput.name,
    });
    const rooms = (setupInput.rooms ?? [])
      .map((room) => normalizeXmppRoomEntry(room))
      .filter((room): room is string => Boolean(room && room !== "*"));
    const patch: Partial<XmppAccountConfig> = {
      enabled: true,
      jid: setupInput.jid ? toBareJid(setupInput.jid) || undefined : undefined,
      password: setupInput.password?.trim() || undefined,
      service: setupInput.service?.trim() || undefined,
      nick: setupInput.nick?.trim() || undefined,
      rooms: rooms.length > 0 ? rooms : undefined,
    };
    return patchScopedAccountConfig({ cfg: namedConfig, channelKey: channel, accountId, patch }) as CoreConfig;
  },
};

export const xmppSetupContract = defineChannelSetupContract({
  fields: {
    jid: { kind: "string", cli: { flags: "--jid <jid>", description: "Bot XMPP address (bot@example.org)" } },
    password: {
      kind: "string",
      sensitive: true,
      cli: { flags: "--password <password>", description: "Bot account password" },
    },
    service: {
      kind: "string",
      cli: { flags: "--service <uri>", description: "Server URI: xmpp://host:5222 or xmpps://host:5223 (optional)" },
    },
    rooms: {
      kind: "string-list",
      cli: { flags: "--rooms <rooms>", description: "Rooms to join (team@conference.example.org)" },
    },
    nick: { kind: "string", cli: { flags: "--nick <nick>", description: "Nickname in rooms" } },
    useEnv: {
      kind: "boolean",
      cli: { flags: "--use-env", description: "Use XMPP_JID and XMPP_PASSWORD from the environment" },
      envVars: ["XMPP_JID", "XMPP_PASSWORD"],
    },
  },
  legacyAdapter: xmppSetupAdapter,
});
