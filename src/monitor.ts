import {
  logInboundDrop,
  createChannelInboundEnvelopeBuilderAsync,
  toInboundMediaFacts,
} from "openclaw/plugin-sdk/channel-inbound";
import { channelIngressRoutes } from "openclaw/plugin-sdk/channel-ingress-runtime";
import {
  bindIngressLifecycleToReplyOptions,
  resolveChannelStreamingBlockEnabled,
} from "openclaw/plugin-sdk/channel-outbound";
import { createChannelPairingController } from "openclaw/plugin-sdk/channel-pairing";
import { resolveLoggerBackedRuntime } from "openclaw/plugin-sdk/extension-shared";
import { channelReadyPatch } from "openclaw/plugin-sdk/gateway-runtime";
import { getAgentScopedMediaLocalRoots } from "openclaw/plugin-sdk/media-local-roots";
import { deliverTextOrMediaReply, type OutboundReplyPayload } from "openclaw/plugin-sdk/reply-payload";
import { resolveAgentRoute } from "openclaw/plugin-sdk/routing";
import type { RuntimeEnv } from "openclaw/plugin-sdk/runtime";
import {
  GROUP_POLICY_BLOCKED_LABEL,
  resolveAllowlistProviderRuntimeGroupPolicy,
  resolveDefaultGroupPolicy,
  warnMissingProviderGroupPolicyFallbackOnce,
} from "openclaw/plugin-sdk/runtime-group-policy";
import type { ChannelAccountSnapshot } from "openclaw/plugin-sdk/status-helpers";
import { normalizeOptionalString, normalizeStringEntries } from "openclaw/plugin-sdk/string-coerce-runtime";
import { resolveXmppAccount } from "./accounts.js";
import {
  fileNameFromUrl,
  mediaSsrfPolicy,
  resolveXmppMediaSettings,
  selectAttachmentUrls,
  stripAttachmentUrls,
} from "./media.js";
import { buildNickMentionRegex } from "./mention.js";
import { connectXmppClient, type XmppClient } from "./client.js";
import { createXmppIngressSubject, xmppIngressIdentity } from "./ingress-identity.js";
import { clearLiveXmppClient, setLiveXmppClient } from "./live-clients.js";
import { normalizeXmppAllowEntry } from "./normalize.js";
import { sanitizeXmppAssistantText } from "./outbound-base.js";
import { resolveXmppRoomMatch, resolveXmppRoomRequireMention } from "./policy.js";
import { createXmppReconnectBackoff } from "./reconnect-backoff.js";
import { getXmppRuntime } from "./runtime.js";
import type { CoreConfig, XmppInboundMessage } from "./types.js";
import { isShareableLink, sendXmppFile } from "./upload.js";
import {
  createXmppIngressMonitor,
  type XmppIngressLifecycle,
  type XmppIngressMonitor,
} from "./xmpp-ingress.js";

const CHANNEL_ID = "xmpp" as const;
type XmppGroupPolicy = "open" | "allowlist" | "disabled";

function hasEntries(entries: Array<string | number> | undefined): boolean {
  return normalizeStringEntries(entries).some((entry) => normalizeXmppAllowEntry(entry));
}

type XmppMonitorOptions = {
  accountId?: string;
  config?: CoreConfig;
  runtime?: RuntimeEnv;
  abortSignal?: AbortSignal;
  statusSink?: (patch: Omit<ChannelAccountSnapshot, "accountId">) => void;
};

export async function monitorXmppProvider(opts: XmppMonitorOptions): Promise<{ stop: () => Promise<void> }> {
  const core = getXmppRuntime();
  const cfg = opts.config ?? (core.config.current() as CoreConfig);
  const account = resolveXmppAccount({ cfg, accountId: opts.accountId });

  const runtime: RuntimeEnv = resolveLoggerBackedRuntime(opts.runtime, core.logging.getChildLogger());

  if (!account.configured) {
    throw new Error(`XMPP is not configured for account "${account.accountId}" (need jid in channels.xmpp).`);
  }
  if (!account.password) {
    throw new Error(
      `XMPP password is missing for account "${account.accountId}" (set channels.xmpp.password, passwordFile, or XMPP_PASSWORD).`,
    );
  }

  const logger = core.logging.getChildLogger({ channel: CHANNEL_ID, accountId: account.accountId });

  let client: XmppClient | null = null;
  let ingressPause: Promise<void> = Promise.resolve();
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const reconnectBackoff = createXmppReconnectBackoff();
  let stopped = false;
  const monitorAbort = new AbortController();
  const abortSignal = opts.abortSignal ? AbortSignal.any([opts.abortSignal, monitorAbort.signal]) : monitorAbort.signal;

  const sendOnLiveClient = async (message: XmppInboundMessage, target: string, text: string) => {
    const replyClient = client;
    if (!replyClient || !replyClient.isReady() || stopped || abortSignal.aborted) {
      throw new Error("XMPP transport disconnected before reply send.");
    }
    if (message.isGroup) {
      await replyClient.joinRoom(target);
      await replyClient.sendMessage(target, "groupchat", text);
    } else {
      await replyClient.sendMessage(target, "chat", text);
    }
    opts.statusSink?.({ lastOutboundAt: Date.now() });
    core.channel.activity.record({ channel: CHANNEL_ID, accountId: account.accountId, direction: "outbound" });
  };

  const ingress: XmppIngressMonitor = createXmppIngressMonitor({
    accountId: account.accountId,
    runtime,
    dispatch: async (message, turnAdoptionLifecycle: XmppIngressLifecycle) => {
      const activeClient = client;
      if (!activeClient || stopped || abortSignal.aborted) {
        return { kind: "failed-retryable", error: new Error("XMPP transport disconnected before ingress dispatch.") };
      }
      // Replies go to the bare JID (direct) or the room JID (group).
      const replyAddress = message.isGroup ? (message.roomJid ?? "") : (message.senderJid ?? "");
      if (!replyAddress) {
        return { kind: "completed" };
      }
      let replyAgentId: string | undefined;
      const sendFileOnLiveClient = async (mediaUrl: string) => {
        const replyClient = client;
        if (!replyClient || !replyClient.isReady() || stopped || abortSignal.aborted) {
          throw new Error("XMPP transport disconnected before reply send.");
        }
        if (message.isGroup) {
          await replyClient.joinRoom(replyAddress);
        }
        await sendXmppFile({
          client: replyClient,
          to: replyAddress,
          type: message.isGroup ? "groupchat" : "chat",
          mediaUrl,
          settings: resolveXmppMediaSettings(account.config),
          localRoots: getAgentScopedMediaLocalRoots(cfg, replyAgentId),
          abortSignal,
        });
        opts.statusSink?.({ lastOutboundAt: Date.now() });
        core.channel.activity.record({ channel: CHANNEL_ID, accountId: account.accountId, direction: "outbound" });
      };
      const deliverReply = async (payload: OutboundReplyPayload) => {
        const text = sanitizeXmppAssistantText(payload.text ?? "");
        await deliverTextOrMediaReply({
          payload: { ...payload, text },
          text,
          sendText: async (chunk) => {
            await sendOnLiveClient(message, replyAddress, chunk);
          },
          sendMedia: async ({ mediaUrl, caption }) => {
            if (caption?.trim()) {
              await sendOnLiveClient(message, replyAddress, caption);
            }
            await sendFileOnLiveClient(mediaUrl);
          },
          onMediaError: async ({ error, mediaUrl }) => {
            runtime.error?.(`xmpp: could not send a file: ${error instanceof Error ? error.message : String(error)}`);
            // A link can still be shared as text; a local file cannot.
            if (isShareableLink(mediaUrl)) {
              await sendOnLiveClient(message, replyAddress, `Attachment: ${mediaUrl}`);
            }
          },
        });
      };
      const pairing = createChannelPairingController({ core, channel: CHANNEL_ID, accountId: account.accountId });

      const rawBody = message.text?.trim() ?? "";
      if (!rawBody) {
        return { kind: "completed" };
      }
      if (turnAdoptionLifecycle?.abortSignal.aborted) {
        return { kind: "failed-retryable", error: turnAdoptionLifecycle.abortSignal.reason };
      }

      opts.statusSink?.({ lastInboundAt: message.timestamp });

      const senderDisplay = message.isGroup
        ? message.senderJid
          ? `${message.senderName} (${message.senderJid})`
          : message.senderName
        : (message.senderJid ?? message.senderName);
      const allowNameMatching = account.config.dangerouslyAllowNameMatching === true;

      const dmPolicy = account.config.dmPolicy ?? "pairing";
      const defaultGroupPolicy = resolveDefaultGroupPolicy(cfg);
      const { groupPolicy, providerMissingFallbackApplied } = resolveAllowlistProviderRuntimeGroupPolicy({
        providerConfigPresent: cfg.channels?.xmpp !== undefined,
        groupPolicy: account.config.groupPolicy,
        defaultGroupPolicy,
      });
      warnMissingProviderGroupPolicyFallbackOnce({
        providerMissingFallbackApplied,
        providerKey: CHANNEL_ID,
        accountId: account.accountId,
        blockedLabel: GROUP_POLICY_BLOCKED_LABEL.room,
        log: (line) => runtime.log?.(line),
      });

      const roomMatch = resolveXmppRoomMatch({ groups: account.config.groups, target: message.roomJid ?? "" });

      const allowTextCommands = core.channel.commands.shouldHandleTextCommands({ cfg, surface: CHANNEL_ID });
      const hasControlCommand = core.channel.text.hasControlCommand(rawBody, cfg);
      const mentionRegexes = core.channel.mentions.buildMentionRegexes(cfg);
      const nickRegex = buildNickMentionRegex(activeClient.nick || account.nick);
      const wasMentioned =
        core.channel.mentions.matchesMentionPatterns(rawBody, mentionRegexes) ||
        (nickRegex ? nickRegex.test(rawBody) : false);
      const requireMention = message.isGroup
        ? resolveXmppRoomRequireMention({ groups: account.config.groups, target: message.roomJid ?? "" })
        : false;
      const routeGroupAllowFrom = roomMatch.groupConfig?.allowFrom ?? roomMatch.wildcardConfig?.allowFrom;
      const accessGroupPolicy: XmppGroupPolicy =
        groupPolicy === "open" && (hasEntries(account.config.groupAllowFrom) || routeGroupAllowFrom !== undefined)
          ? "allowlist"
          : groupPolicy;
      const peerId = message.target;
      const route = resolveAgentRoute({
        cfg,
        channel: CHANNEL_ID,
        accountId: account.accountId,
        peer: { kind: message.isGroup ? "group" : "direct", id: peerId },
      });
      replyAgentId = route.agentId;
      const access = await core.channel.inbound.ingress
        .createResolver({
          channelId: CHANNEL_ID,
          accountId: account.accountId,
          identity: xmppIngressIdentity,
          cfg,
          readStoreAllowFrom: async () => await pairing.readAllowFromStore(),
        })
        .message({
          subject: createXmppIngressSubject(message),
          conversation: { kind: message.isGroup ? "group" : "direct", id: peerId },
          contextBinding: {
            agentId: route.agentId,
            sessionKey: route.sessionKey,
            ...(message.messageId ? { messageId: message.messageId } : {}),
            inboundEventKind: "user_request",
          },
          route: message.isGroup
            ? channelIngressRoutes(
                groupPolicy === "allowlist" && {
                  id: "xmpp:room",
                  allowed: roomMatch.hasConfiguredGroups && roomMatch.allowed,
                  precedence: 0,
                  matchId: "xmpp-room",
                  blockReason: "room_not_allowlisted",
                },
                (roomMatch.groupConfig?.enabled === false || roomMatch.wildcardConfig?.enabled === false) && {
                  id: "xmpp:room-enabled",
                  enabled: false,
                  precedence: 10,
                  blockReason: "room_disabled",
                },
                routeGroupAllowFrom !== undefined && {
                  id: "xmpp:room-sender",
                  precedence: 20,
                  senderPolicy: "replace",
                  senderAllowFrom: routeGroupAllowFrom,
                },
              )
            : [],
          mentionFacts: message.isGroup ? { canDetectMention: true, wasMentioned, hasAnyMention: wasMentioned } : undefined,
          dmPolicy,
          groupPolicy: accessGroupPolicy,
          policy: {
            groupAllowFromFallbackToAllowFrom: false,
            mutableIdentifierMatching: allowNameMatching ? "enabled" : "disabled",
            activation: { requireMention: message.isGroup && requireMention, allowTextCommands },
          },
          allowFrom: account.config.allowFrom,
          groupAllowFrom: account.config.groupAllowFrom,
          command: { allowTextCommands, hasControlCommand },
        });
      const commandAuthorized = access.commandAccess.authorized;

      if (access.ingress.admission === "pairing-required") {
        await pairing.issueChallenge({
          senderId: message.senderJid ?? "",
          senderIdLine: `Your XMPP address: ${message.senderJid ?? message.senderName}`,
          meta: { name: message.senderJid ?? undefined },
          sendPairingReply: async (text) => {
            await deliverReply({ text });
          },
          onReplyError: (err) => {
            runtime.error?.(`xmpp: pairing reply failed for ${senderDisplay}: ${String(err)}`);
          },
        });
        runtime.log?.(`xmpp: drop DM sender ${senderDisplay} (dmPolicy=${dmPolicy})`);
        return { kind: "completed" };
      }
      if (access.ingress.admission === "skip") {
        runtime.log?.(`xmpp: drop room ${message.roomJid ?? ""} message (missing-mention)`);
        return { kind: "completed" };
      }
      if (access.ingress.admission !== "dispatch") {
        if (message.isGroup && access.ingress.decisiveGateId === "command" && access.commandAccess.shouldBlockControlCommand) {
          logInboundDrop({
            log: (line) => runtime.log?.(line),
            channel: CHANNEL_ID,
            reason: "control command (unauthorized)",
            target: senderDisplay,
          });
          return { kind: "completed" };
        }
        if (message.isGroup) {
          if (access.routeAccess.reason === "room_not_allowlisted") {
            runtime.log?.(`xmpp: drop room ${message.roomJid ?? ""} (not allowlisted)`);
          } else if (access.routeAccess.reason === "room_disabled") {
            runtime.log?.(`xmpp: drop room ${message.roomJid ?? ""} (disabled)`);
          } else {
            runtime.log?.(`xmpp: drop room sender ${senderDisplay} (policy=${groupPolicy})`);
          }
        } else {
          runtime.log?.(`xmpp: drop DM sender ${senderDisplay} (dmPolicy=${dmPolicy})`);
        }
        return { kind: "completed" };
      }

      if (turnAdoptionLifecycle?.abortSignal.aborted) {
        return { kind: "failed-retryable", error: turnAdoptionLifecycle.abortSignal.reason };
      }

      // Show "typing…" in the person's client while the agent works (XEP-0085).
      void activeClient
        .sendChatState(replyAddress, message.isGroup ? "groupchat" : "chat", "composing")
        .catch(() => undefined);

      // Files are fetched only here, after the sender has passed every access check.
      const mediaSettings = resolveXmppMediaSettings(account.config);
      const attachmentUrls = mediaSettings.enabled ? selectAttachmentUrls(message.attachmentUrls ?? []) : [];
      const downloads: Array<{ url: string; path: string; contentType?: string; fileName?: string }> = [];
      for (const url of attachmentUrls) {
        if (turnAdoptionLifecycle?.abortSignal.aborted || abortSignal.aborted) {
          break;
        }
        const fileNameHint = fileNameFromUrl(url);
        try {
          const ssrfPolicy = mediaSsrfPolicy(mediaSettings);
          const saved = await core.channel.media.saveRemoteMedia({
            url,
            subdir: "inbound",
            maxBytes: mediaSettings.maxBytes,
            requireHttps: true,
            maxRedirects: 3,
            timeoutMs: 120_000,
            requestInit: { signal: abortSignal },
            ...(fileNameHint ? { filePathHint: fileNameHint } : {}),
            ...(ssrfPolicy ? { ssrfPolicy } : {}),
          });
          const fileName = saved.fileName ?? fileNameHint;
          downloads.push({
            url,
            path: saved.path,
            ...(saved.contentType ? { contentType: saved.contentType } : {}),
            ...(fileName ? { fileName } : {}),
          });
        } catch (err) {
          // The link stays in the text. Only the host is logged: upload links can carry access tokens.
          const code = (err as { code?: unknown } | null)?.code;
          runtime.log?.(
            `xmpp: attachment from ${senderDisplay} was not downloaded (host ${new URL(url).hostname}, ${
              typeof code === "string" ? code : "error"
            })`,
          );
        }
      }
      const agentBody =
        downloads.length > 0
          ? stripAttachmentUrls(
              rawBody,
              downloads.map((download) => download.url),
            )
          : rawBody;
      const media = toInboundMediaFacts(
        downloads.map((download) => ({
          path: download.path,
          url: download.url,
          contentType: download.contentType,
          fileName: download.fileName,
          messageId: message.messageId,
        })),
      );

      const fromLabel = message.isGroup ? (message.roomJid ?? peerId) : senderDisplay;
      const buildEnvelope = await createChannelInboundEnvelopeBuilderAsync({ cfg, route });
      const body = buildEnvelope({
        channel: "XMPP",
        from: message.isGroup ? `${message.senderName} in ${fromLabel}` : fromLabel,
        timestamp: message.timestamp,
        body: agentBody,
      });

      const groupSystemPrompt = normalizeOptionalString(roomMatch.groupConfig?.systemPrompt);
      const blockStreamingEnabled = resolveChannelStreamingBlockEnabled(account.config);
      const replyTarget = message.isGroup ? peerId : `xmpp:${peerId}`;

      const ctxPayload = core.channel.inbound.buildContext({
        channelIngress: access,
        channel: CHANNEL_ID,
        accountId: route.accountId,
        messageId: message.messageId,
        timestamp: message.timestamp,
        from: replyTarget,
        sender: {
          id: message.senderJid ?? `nick:${message.senderName}`,
          name: message.isGroup ? message.senderName : (message.senderJid ?? message.senderName),
        },
        conversation: { kind: message.isGroup ? "group" : "direct", id: peerId, label: fromLabel },
        route: {
          agentId: route.agentId,
          dmScope: route.dmScope,
          accountId: route.accountId,
          routeSessionKey: route.sessionKey,
        },
        reply: { to: replyTarget, originatingTo: replyTarget },
        message: { body, bodyForAgent: agentBody, rawBody: agentBody, commandBody: agentBody },
        ...(media.length > 0 ? { media } : {}),
        access: {
          commands: { authorized: commandAuthorized },
          mentions: { canDetectMention: message.isGroup, wasMentioned },
        },
        extra: {
          GroupSubject: message.isGroup ? message.roomJid : undefined,
          GroupSystemPrompt: message.isGroup ? groupSystemPrompt : undefined,
        },
      });

      try {
        await core.channel.inbound.dispatch({
          cfg,
          channel: CHANNEL_ID,
          accountId: account.accountId,
          route: { agentId: route.agentId, sessionKey: route.sessionKey },
          ctxPayload,
          delivery: {
            deliver: async (payload) => {
              await deliverReply(payload);
            },
            onError: (err, info) => {
              runtime.error?.(`xmpp ${info.kind} reply failed: ${String(err)}`);
            },
          },
          replyPipeline: {},
          replyOptions: {
            ...bindIngressLifecycleToReplyOptions(turnAdoptionLifecycle),
            skillFilter: roomMatch.groupConfig?.skills,
            disableBlockStreaming: typeof blockStreamingEnabled === "boolean" ? !blockStreamingEnabled : undefined,
          },
          record: {
            onRecordError: (err) => {
              runtime.error?.(`xmpp: failed updating session meta: ${String(err)}`);
            },
          },
        });
      } finally {
        // Clear "typing…" if the turn ended without a visible reply.
        void client
          ?.sendChatState(replyAddress, message.isGroup ? "groupchat" : "chat", "active")
          .catch(() => undefined);
      }
      return undefined;
    },
  });

  function scheduleReconnect(): number | undefined {
    if (stopped || abortSignal.aborted || reconnectTimer) {
      return undefined;
    }
    opts.statusSink?.({ connected: false, lifecycle: "recovering" });
    const delayMs = reconnectBackoff.nextDelayMs();
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connect().catch((error: unknown) => {
        if (stopped || abortSignal.aborted) {
          return;
        }
        const text = error instanceof Error ? error.message : String(error);
        logger.error(`[${account.accountId}] XMPP reconnect failed: ${text}`);
        opts.statusSink?.({ lastError: text });
        scheduleReconnect();
      });
    }, delayMs);
    return delayMs;
  }

  async function connect() {
    if (stopped || abortSignal.aborted) {
      return;
    }
    const ingressConnection = ingress.openConnection();
    let nextClient: XmppClient | null = null;
    nextClient = await connectXmppClient({
      jid: account.jid,
      password: account.password,
      resource: account.resource,
      ...(account.service ? { service: account.service } : {}),
      allowPlaintext: account.allowPlaintext,
      nick: account.nick,
      rooms: account.rooms,
      abortSignal,
      onError: (error) => {
        logger.error(`[${account.accountId}] XMPP error: ${error.message}`);
      },
      onRoomJoinError: (room, error) => {
        logger.warn?.(`[${account.accountId}] XMPP room ${room}: ${error.message}`);
      },
      onDisconnect: () => {
        if (stopped || abortSignal.aborted) {
          return;
        }
        ingressPause = ingress.pause();
        if (nextClient) {
          clearLiveXmppClient(account.accountId, nextClient);
        }
        client = null;
        opts.statusSink?.({ lastDisconnect: { at: Date.now() } });
        const delayMs = scheduleReconnect();
        if (delayMs !== undefined) {
          logger.warn?.(`[${account.accountId}] XMPP connection closed; reconnecting in ${delayMs}ms`);
        }
      },
      onMessage: async (event) => {
        await ingressConnection.accept({
          stanzaXml: event.stanzaXml,
          connectedJid: event.connectedJid,
          connectedNick: account.nick,
          ...(event.occupantJid ? { occupantJid: event.occupantJid } : {}),
        });
        core.channel.activity.record({
          channel: CHANNEL_ID,
          accountId: account.accountId,
          direction: "inbound",
          at: Date.now(),
        });
      },
    });
    if (stopped || abortSignal.aborted) {
      await nextClient.quit("shutdown");
      return;
    }
    client = nextClient;
    setLiveXmppClient(account.accountId, nextClient);
    await ingressPause;
    if (client !== nextClient || !nextClient.isReady()) {
      return;
    }
    ingress.start();
    reconnectBackoff.markConnected();
    opts.statusSink?.(channelReadyPatch());
    logger.info(
      `[${account.accountId}] connected as ${nextClient.jid}${nextClient.isEncrypted() ? " (tls)" : " (unencrypted)"}`,
    );
  }

  try {
    await connect();
  } catch (error) {
    await ingress.stop();
    throw error;
  }

  let stopTask: Promise<void> | undefined;
  return {
    stop: () => {
      stopTask ??= (async () => {
        stopped = true;
        if (!abortSignal.aborted) {
          monitorAbort.abort();
        }
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        const current = client;
        client = null;
        if (current) {
          clearLiveXmppClient(account.accountId, current);
          await current.quit("shutdown");
        }
        await ingress.stop();
      })();
      return stopTask;
    },
  };
}
