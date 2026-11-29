import { describeAccountSnapshot } from "openclaw/plugin-sdk/account-helpers";
import { DEFAULT_ACCOUNT_ID } from "openclaw/plugin-sdk/account-id";
import { formatNormalizedAllowFromEntries } from "openclaw/plugin-sdk/allow-from";
import {
  adaptScopedAccountAccessor,
  createScopedChannelConfigAdapter,
  createScopedDmSecurityResolver,
} from "openclaw/plugin-sdk/channel-config-helpers";
import type { ChannelOutboundAdapter } from "openclaw/plugin-sdk/channel-contract";
import { createChatChannelPlugin, type ChannelPlugin } from "openclaw/plugin-sdk/channel-core";
import { identityEntryAuthenticationClassifier } from "openclaw/plugin-sdk/channel-ingress-runtime";
import {
  createAccountStatusSink,
  createReplyToFanout,
  defineChannelMessageAdapter,
  runPassiveAccountLifecycle,
  type ChannelMessageSendTextContext,
} from "openclaw/plugin-sdk/channel-outbound";
import {
  buildMutableAllowEntryDetector,
  collectStandardAllowlistLists,
  createAllowlistProviderOpenWarningCollector,
  createConditionalWarningCollector,
  createDangerousNameMatchingMutableAllowlistWarningCollector,
} from "openclaw/plugin-sdk/channel-policy";
import { attachChannelToResult } from "openclaw/plugin-sdk/channel-send-result";
import { PAIRING_APPROVED_MESSAGE } from "openclaw/plugin-sdk/channel-status";
import {
  createChannelDirectoryAdapter,
  createResolvedDirectoryEntriesLister,
} from "openclaw/plugin-sdk/directory-runtime";
import {
  buildProbeChannelStatusSummary,
  createComputedAccountStatusAdapter,
  createDefaultChannelRuntimeState,
} from "openclaw/plugin-sdk/status-helpers";
import {
  listXmppAccountIds,
  resolveDefaultXmppAccountId,
  resolveXmppAccount,
  type ResolvedXmppAccount,
} from "./accounts.js";
import { isLoopbackAddress } from "./net-utils.js";
import { XmppChannelConfigSchema } from "./config-schema.js";
import { xmppIngressIdentity } from "./ingress-identity.js";
import {
  ROOM_PREFIX,
  isRoomTarget,
  looksLikeXmppTargetId,
  normalizeXmppAllowEntry,
  normalizeXmppMessagingTarget,
  normalizeXmppRoomEntry,
  parseXmppTarget,
  resolveXmppOutboundSessionRoute,
} from "./normalize.js";
import { xmppOutboundBaseAdapter } from "./outbound-base.js";
import { resolveXmppRoomRequireMention, resolveXmppRoomToolPolicy } from "./policy.js";
import { probeXmpp } from "./probe.js";
import { collectRuntimeConfigAssignments, secretTargetRegistryEntries } from "./secret-contract.js";
import {
  sendFileXmpp,
  sendXmppMessages,
  sendMessageXmpp as sendXmppMessageText,
  type SendXmppResult,
} from "./send.js";
import { isShareableLink } from "./upload.js";
import { xmppSetupContract } from "./setup-core.js";
import type { CoreConfig, XmppProbe } from "./types.js";

function xmppAccountDetails(account: ResolvedXmppAccount) {
  return {
    jid: account.jid,
    service: account.service,
    rooms: account.rooms,
    passwordSource: account.passwordSource,
    tokenStatus: account.tokenStatus,
  };
}

function toXmppMessageResult({ target, ...result }: SendXmppResult) {
  return { ...result, target: { kind: "conversation" as const, id: target } };
}

async function sendXmppMessage(ctx: ChannelMessageSendTextContext, text = ctx.text) {
  return toXmppMessageResult(
    await sendXmppMessageText(ctx.to, text, {
      cfg: ctx.cfg,
      accountId: ctx.accountId ?? undefined,
      replyTo: ctx.replyToId ?? undefined,
      abortSignal: ctx.signal,
      onPlatformSendDispatch: ctx.onPlatformSendDispatch,
    }),
  );
}

const sendFormattedXmppText: NonNullable<ChannelOutboundAdapter["sendFormattedText"]> = async (ctx) => {
  const { chunkTextWithMode, resolveChunkMode, resolveTextChunkLimit } = await import(
    "openclaw/plugin-sdk/reply-chunking"
  );
  const accountId = ctx.accountId ?? undefined;
  const textLimit =
    ctx.formatting?.textLimit ??
    resolveTextChunkLimit(ctx.cfg, "xmpp", accountId, { fallbackLimit: xmppOutboundBaseAdapter.textChunkLimit });
  const chunkMode = ctx.formatting?.chunkMode ?? resolveChunkMode(ctx.cfg, "xmpp", accountId);
  const nextReplyToId = createReplyToFanout(ctx);
  const results = await sendXmppMessages(
    ctx.to,
    ctx.text,
    { cfg: ctx.cfg, accountId, abortSignal: ctx.abortSignal, onPlatformSendDispatch: ctx.onPlatformSendDispatch },
    (preparedText) =>
      chunkTextWithMode(preparedText, textLimit, chunkMode).map((text) => ({ text, replyTo: nextReplyToId() })),
    async (result) => {
      await ctx.onDeliveryResult?.(attachChannelToResult("xmpp", toXmppMessageResult(result)));
    },
  );
  return results.map((result) => attachChannelToResult("xmpp", toXmppMessageResult(result)));
};

const xmppMessageAdapter = defineChannelMessageAdapter({
  id: "xmpp",
  durableFinal: {
    capabilities: { text: true, media: true, replyTo: true },
  },
  send: {
    text: sendXmppMessage,
    media: async (ctx) => {
      if (!ctx.mediaUrl) {
        return await sendXmppMessage(ctx);
      }
      try {
        // The caption goes first, then the file, the way XMPP clients send them.
        if (ctx.text?.trim()) {
          await sendXmppMessage(ctx);
        }
        return toXmppMessageResult(
          await sendFileXmpp(ctx.to, ctx.mediaUrl, {
            cfg: ctx.cfg,
            accountId: ctx.accountId ?? undefined,
            abortSignal: ctx.signal,
            onPlatformSendDispatch: ctx.onPlatformSendDispatch,
            ...(ctx.mediaLocalRoots ? { localRoots: ctx.mediaLocalRoots } : {}),
            ...(ctx.mediaReadFile ? { readFile: ctx.mediaReadFile } : {}),
          }),
        );
      } catch (error) {
        // No upload service, or the upload failed: a link can still go out as text.
        if (!isShareableLink(ctx.mediaUrl)) {
          throw error;
        }
        return await sendXmppMessage(ctx, `Attachment: ${ctx.mediaUrl}`);
      }
    },
  },
});

// Room nickname entries (`nick:alice`) are mutable; bare JIDs are stable.
const isXmppMutableAllowEntry = buildMutableAllowEntryDetector({
  stableIdPattern: /^(?:(?:xmpp|user):)?[^\s@:]+@[^\s@]+$/i,
});

const collectXmppMutableAllowlistWarnings = createDangerousNameMatchingMutableAllowlistWarningCollector({
  channel: "xmpp",
  detector: isXmppMutableAllowEntry,
  collectLists: (scope) => collectStandardAllowlistLists(scope, { includeGroups: true, groupField: "allowFrom" }),
});

const meta = {
  id: "xmpp",
  label: "XMPP",
  selectionLabel: "XMPP / Jabber (JID + Password)",
  docsPath: "https://github.com/rickysinghmba/openclaw-xmpp#readme",
  docsLabel: "xmpp",
  blurb: "XMPP (Jabber): Conversations, Gajim, Monal, Dino, Snikket; DMs and group chat rooms.",
  order: 85,
  detailLabel: "XMPP",
  systemImage: "bubble.left.and.bubble.right",
  markdownCapable: false,
};

const listXmppDirectoryPeersFromConfig = createResolvedDirectoryEntriesLister<ResolvedXmppAccount>({
  kind: "user",
  resolveAccount: adaptScopedAccountAccessor(resolveXmppAccount),
  resolveSources: (account) => [
    account.config.allowFrom ?? [],
    account.config.groupAllowFrom ?? [],
    ...Object.values(account.config.groups ?? {}).map((group) => group.allowFrom ?? []),
  ],
  normalizeId: (entry) => {
    const normalized = normalizeXmppAllowEntry(entry);
    return normalized && normalized !== "*" ? normalized : null;
  },
});

const listXmppDirectoryGroupsFromConfig = createResolvedDirectoryEntriesLister<ResolvedXmppAccount>({
  kind: "group",
  resolveAccount: adaptScopedAccountAccessor(resolveXmppAccount),
  resolveSources: (account) => [account.rooms, Object.keys(account.config.groups ?? {})],
  normalizeId: (entry) => {
    const room = normalizeXmppRoomEntry(entry);
    return room && room !== "*" ? `${ROOM_PREFIX}${room}` : null;
  },
});

const xmppConfigAdapter = createScopedChannelConfigAdapter<ResolvedXmppAccount, ResolvedXmppAccount>({
  sectionKey: "xmpp",
  listAccountIds: listXmppAccountIds,
  resolveAccount: adaptScopedAccountAccessor(resolveXmppAccount),
  defaultAccountId: resolveDefaultXmppAccountId,
  clearBaseFields: ["name", "jid", "password", "passwordFile", "service", "resource", "nick", "rooms"],
  resolveAllowFrom: (account: ResolvedXmppAccount) => account.config.allowFrom,
  formatAllowFrom: (allowFrom) =>
    formatNormalizedAllowFromEntries({ allowFrom, normalizeEntry: normalizeXmppAllowEntry }),
  resolveDefaultTo: (account: ResolvedXmppAccount) => account.config.defaultTo,
});

const resolveXmppDmPolicy = createScopedDmSecurityResolver<ResolvedXmppAccount>({
  channelKey: "xmpp",
  resolvePolicy: (account) => account.config.dmPolicy,
  resolveAllowFrom: (account) => account.config.allowFrom,
  policyPathSuffix: "dmPolicy",
  classifyEntryAuthentication: identityEntryAuthenticationClassifier(xmppIngressIdentity),
  normalizeEntry: (raw) => normalizeXmppAllowEntry(raw),
});

const collectXmppGroupPolicyWarnings = createAllowlistProviderOpenWarningCollector<ResolvedXmppAccount>({
  providerConfigPresent: (cfg) => cfg.channels?.xmpp !== undefined,
  resolveGroupPolicy: (account) => account.config.groupPolicy,
  buildOpenWarning: {
    surface: "XMPP rooms",
    openBehavior: "allows all rooms and occupants (mention-gated)",
    remediation: 'Prefer channels.xmpp.groupPolicy="allowlist" with channels.xmpp.groups',
  },
});
const collectXmppOpenGroupFindings = createConditionalWarningCollector.findings({
  collectWarnings: collectXmppGroupPolicyWarnings,
  checkId: "channels.xmpp.groups.open",
  severity: "warn",
  title: "XMPP security warning",
});

function serviceHost(service: string | undefined, domain: string): string {
  if (!service) {
    return domain;
  }
  try {
    return new URL(service).hostname;
  } catch {
    return "";
  }
}

const collectXmppSecurityWarnings = (params: { account: ResolvedXmppAccount; cfg: CoreConfig }) => [
  ...collectXmppOpenGroupFindings(params),
  ...(params.account.allowPlaintext && !isLoopbackAddress(serviceHost(params.account.service, params.account.domain))
    ? [
        "- XMPP allowPlaintext is on (channels.xmpp.allowPlaintext=true); if the server does not offer TLS, the password and messages travel unencrypted.",
      ]
    : []),
  ...(params.account.passwordSource === "config"
    ? ["- XMPP password is stored in the config file; prefer channels.xmpp.passwordFile or XMPP_PASSWORD."]
    : []),
];

export const xmppPlugin: ChannelPlugin<ResolvedXmppAccount, XmppProbe> = createChatChannelPlugin({
  base: {
    id: "xmpp",
    meta: { ...meta, quickstartAllowFrom: true },
    setupContract: xmppSetupContract,
    capabilities: {
      chatTypes: ["direct", "group"],
      media: true,
      blockStreaming: true,
    },
    reload: { configPrefixes: ["channels.xmpp"], accountScopedRestart: true },
    configSchema: XmppChannelConfigSchema,
    config: {
      ...xmppConfigAdapter,
      hasConfiguredState: ({ env }) => typeof env?.XMPP_JID === "string" && env.XMPP_JID.trim().length > 0,
      isConfigured: (account) => account.configured,
      describeAccount: (account) =>
        describeAccountSnapshot({ account, configured: account.configured, extra: xmppAccountDetails(account) }),
    },
    secrets: { secretTargetRegistryEntries, collectRuntimeConfigAssignments },
    doctor: {
      groupAllowFromFallbackToAllowFrom: false,
      collectMutableAllowlistWarnings: collectXmppMutableAllowlistWarnings,
    },
    groups: {
      resolveRequireMention: ({ cfg, accountId, groupId }) => {
        const account = resolveXmppAccount({ cfg: cfg as CoreConfig, accountId });
        if (!groupId) {
          return true;
        }
        const room = parseXmppTarget(groupId)?.jid ?? groupId;
        return resolveXmppRoomRequireMention({ groups: account.config.groups, target: room });
      },
      resolveToolPolicy: ({ cfg, accountId, groupId }) => {
        const account = resolveXmppAccount({ cfg: cfg as CoreConfig, accountId });
        if (!groupId) {
          return undefined;
        }
        const room = parseXmppTarget(groupId)?.jid ?? groupId;
        return resolveXmppRoomToolPolicy({ groups: account.config.groups, target: room });
      },
    },
    messaging: {
      targetPrefixes: ["xmpp", "room"],
      normalizeTarget: normalizeXmppMessagingTarget,
      inferTargetChatType: ({ to }) => {
        const target = normalizeXmppMessagingTarget(to);
        return target ? (isRoomTarget(target) ? "group" : "direct") : undefined;
      },
      resolveOutboundSessionRoute: resolveXmppOutboundSessionRoute,
      targetResolver: {
        looksLikeId: looksLikeXmppTargetId,
        hint: "<user@example.org|room:room@conference.example.org>",
      },
    },
    message: xmppMessageAdapter,
    resolver: {
      resolveTargets: async ({ inputs, kind }) =>
        inputs.map((input) => {
          const parsed = parseXmppTarget(kind === "group" && !isRoomTarget(input) ? `${ROOM_PREFIX}${input}` : input);
          if (!parsed) {
            return { input, resolved: false, note: "invalid XMPP address" };
          }
          if (kind === "group") {
            const id = `${ROOM_PREFIX}${parsed.jid}`;
            return { input, resolved: true, id, name: parsed.jid };
          }
          if (parsed.kind === "group") {
            return { input, resolved: false, note: "expected a user address" };
          }
          return { input, resolved: true, id: parsed.jid, name: parsed.jid };
        }),
    },
    directory: createChannelDirectoryAdapter({
      listPeers: async (params) => listXmppDirectoryPeersFromConfig(params),
      listGroups: async (params) => {
        const entries = await listXmppDirectoryGroupsFromConfig(params);
        return entries.map((entry) => Object.assign({}, entry, { name: entry.id.slice(ROOM_PREFIX.length) }));
      },
    }),
    status: createComputedAccountStatusAdapter<ResolvedXmppAccount, XmppProbe>({
      defaultRuntime: createDefaultChannelRuntimeState(DEFAULT_ACCOUNT_ID),
      buildChannelSummary: ({ account, snapshot }) => ({
        ...buildProbeChannelStatusSummary(snapshot),
        jid: account.jid,
        service: account.service,
        rooms: account.rooms,
      }),
      probeAccount: async ({ cfg, account, timeoutMs }) =>
        probeXmpp(cfg as CoreConfig, { accountId: account.accountId, timeoutMs }),
      resolveAccountSnapshot: ({ account }) => ({
        accountId: account.accountId,
        name: account.name,
        enabled: account.enabled,
        configured: account.configured,
        extra: xmppAccountDetails(account),
      }),
    }),
    gateway: {
      startAccount: async (ctx) => {
        const account = ctx.account;
        const statusSink = createAccountStatusSink(ctx);
        if (!account.configured) {
          throw new Error(`XMPP is not configured for account "${account.accountId}" (need jid in channels.xmpp).`);
        }
        ctx.log?.info?.(`[${account.accountId}] starting XMPP provider (${account.jid})`);
        const { monitorXmppProvider } = await import("./channel-runtime.js");
        await runPassiveAccountLifecycle({
          abortSignal: ctx.abortSignal,
          start: async () =>
            await monitorXmppProvider({
              accountId: account.accountId,
              config: ctx.cfg,
              runtime: ctx.runtime,
              abortSignal: ctx.abortSignal,
              statusSink,
            }),
          stop: async (monitor) => {
            await monitor.stop();
          },
        });
      },
    },
  },
  pairing: {
    text: {
      idLabel: "xmppAddress",
      message: PAIRING_APPROVED_MESSAGE,
      normalizeAllowEntry: (entry) => normalizeXmppAllowEntry(entry),
      notify: async ({ cfg, id, message, accountId }) => {
        const target = normalizeXmppAllowEntry(id);
        if (!target || target === "*") {
          throw new Error(`invalid XMPP pairing id: ${id}`);
        }
        const { sendMessageXmpp } = await import("./channel-runtime.js");
        await sendMessageXmpp(target, message, { cfg: cfg as CoreConfig, accountId });
      },
    },
  },
  security: {
    resolveDmPolicy: resolveXmppDmPolicy,
    collectWarnings: collectXmppSecurityWarnings,
  },
  outbound: {
    base: { ...xmppOutboundBaseAdapter, sendFormattedText: sendFormattedXmppText },
    attachedResults: {
      channel: "xmpp",
      sendText: ({ onDeliveryResult: _onDeliveryResult, ...ctx }) => xmppMessageAdapter.send.text(ctx),
      sendMedia: ({ onDeliveryResult: _onDeliveryResult, mediaUrl, ...ctx }) =>
        xmppMessageAdapter.send.media({ ...ctx, mediaUrl: mediaUrl ?? "" }),
    },
  },
});
