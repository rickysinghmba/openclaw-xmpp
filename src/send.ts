import {
  createChannelPartialDeliveryError,
  isChannelPartialDeliveryError,
} from "openclaw/plugin-sdk/channel-inbound";
import {
  createMessageReceiptFromOutboundResults,
  type MessageReceipt,
} from "openclaw/plugin-sdk/channel-outbound";
import { captureEffectAuthority } from "openclaw/plugin-sdk/fetch-runtime";
import { resolveMarkdownTableMode } from "openclaw/plugin-sdk/markdown-table-runtime";
import { requireRuntimeConfig } from "openclaw/plugin-sdk/plugin-config-runtime";
import { convertMarkdownTables, stripMarkdown } from "openclaw/plugin-sdk/text-chunking";
import { resolveXmppAccount, type ResolvedXmppAccount } from "./accounts.js";
import { connectXmppClient, type XmppClient } from "./client.js";
import { getLiveXmppClient } from "./live-clients.js";
import { formatXmppTarget, parseXmppTarget } from "./normalize.js";
import { resolveXmppMediaSettings } from "./media.js";
import { getOptionalXmppRuntime } from "./runtime.js";
import type { CoreConfig } from "./types.js";
import { sendXmppFile } from "./upload.js";

type SendXmppOptions = {
  cfg: CoreConfig;
  accountId?: string;
  replyTo?: string;
  abortSignal?: AbortSignal;
  onPlatformSendDispatch?: () => Promise<void>;
};

export type SendXmppResult = {
  messageId: string;
  /** Canonical target: the bare JID, or `room:<room-jid>`. */
  target: string;
  receipt: MessageReceipt;
};

async function openClient(
  account: ResolvedXmppAccount,
  abortSignal?: AbortSignal,
): Promise<{ client: XmppClient; owned: boolean }> {
  const live = getLiveXmppClient(account.accountId);
  if (live) {
    return { client: live, owned: false };
  }
  if (!account.password) {
    throw new Error(
      `XMPP password is missing for account "${account.accountId}" (set channels.xmpp.password, passwordFile, or XMPP_PASSWORD).`,
    );
  }
  // No running monitor (for example a one-off CLI send): open a short session
  // with its own resource so it does not replace the monitor's connection.
  const client = await connectXmppClient({
    jid: account.jid,
    password: account.password,
    resource: `${account.resource}-send-${Math.random().toString(36).slice(2, 8)}`,
    ...(account.service ? { service: account.service } : {}),
    allowPlaintext: account.allowPlaintext,
    nick: account.nick,
    connectTimeoutMs: 12_000,
    pingIntervalMs: 0,
    ...(abortSignal ? { abortSignal } : {}),
  });
  return { client, owned: true };
}

export async function sendXmppMessages(
  to: string,
  text: string,
  opts: SendXmppOptions,
  planMessages: (preparedText: string) => readonly { text: string; replyTo?: string }[] = (preparedText) => [
    { text: preparedText, replyTo: opts.replyTo },
  ],
  onDeliveryResult?: (result: SendXmppResult) => Promise<void> | void,
): Promise<SendXmppResult[]> {
  const effect = captureEffectAuthority();
  const cfg = requireRuntimeConfig(opts.cfg, "XMPP send") as CoreConfig;
  const account = resolveXmppAccount({ cfg, accountId: opts.accountId });

  if (!account.configured) {
    throw new Error(`XMPP is not configured for account "${account.accountId}" (need jid in channels.xmpp).`);
  }

  const parsed = parseXmppTarget(to);
  if (!parsed) {
    throw new Error(`Invalid XMPP target: ${to}`);
  }
  const target = formatXmppTarget(parsed);
  const tableMode = resolveMarkdownTableMode({ cfg, channel: "xmpp", accountId: account.accountId });
  if (!text) {
    return [];
  }
  // Render the whole message before splitting so code, links and tables keep their context.
  const prepared = stripMarkdown(convertMarkdownTables(text.trim(), tableMode));
  if (!prepared.trim()) {
    throw new Error("Message must be non-empty for XMPP sends");
  }
  const messages = planMessages(prepared);
  opts.abortSignal?.throwIfAborted();

  const { client, owned } = await openClient(account, opts.abortSignal);
  const results: SendXmppResult[] = [];
  try {
    opts.abortSignal?.throwIfAborted();
    if (parsed.kind === "group") {
      await effect.initiate(async () => {
        opts.abortSignal?.throwIfAborted();
        await client.joinRoom(parsed.jid);
      });
    }
    for (const message of messages) {
      opts.abortSignal?.throwIfAborted();
      if (!client.isReady()) {
        throw new Error("XMPP connection closed before send");
      }
      await opts.onPlatformSendDispatch?.();
      opts.abortSignal?.throwIfAborted();
      const messageId = await effect.initiate(() =>
        client.sendMessage(parsed.jid, parsed.kind === "group" ? "groupchat" : "chat", message.text, {
          ...(message.replyTo ? { replyTo: message.replyTo } : {}),
        }),
      );
      const result: SendXmppResult = {
        messageId,
        target,
        receipt: createMessageReceiptFromOutboundResults({
          results: [{ channel: "xmpp", messageId, conversationId: target }],
          kind: "text",
          ...(message.replyTo ? { replyToId: message.replyTo } : {}),
        }),
      };
      results.push(result);
      getOptionalXmppRuntime()?.channel.activity.record({
        channel: "xmpp",
        accountId: account.accountId,
        direction: "outbound",
      });
      await onDeliveryResult?.(result);
    }
    return results;
  } catch (error) {
    if (results.length === 0) {
      throw error;
    }
    const partial = isChannelPartialDeliveryError(error) ? error.deliveryResult : undefined;
    const receipt = createMessageReceiptFromOutboundResults({
      results: [
        ...results.map((result) => ({ receipt: result.receipt })),
        ...(partial?.receipt ? [{ receipt: partial.receipt }] : []),
        ...(partial?.messageIds ?? [])
          .filter((messageId) => !partial?.receipt?.platformMessageIds.includes(messageId))
          .map((messageId) => ({ channel: "xmpp", messageId, conversationId: target })),
      ],
      kind: "text",
    });
    throw createChannelPartialDeliveryError(error, {
      ...partial,
      messageIds: receipt.platformMessageIds,
      receipt,
      visibleReplySent: true,
    });
  } finally {
    if (owned) {
      await client.quit("sent");
    }
  }
}

/** Uploads a file to the server and sends it to a person or room as an attachment. */
export async function sendFileXmpp(
  to: string,
  mediaUrl: string,
  opts: SendXmppOptions & { localRoots?: readonly string[]; readFile?: (filePath: string) => Promise<Buffer> },
): Promise<SendXmppResult> {
  const effect = captureEffectAuthority();
  const cfg = requireRuntimeConfig(opts.cfg, "XMPP send") as CoreConfig;
  const account = resolveXmppAccount({ cfg, accountId: opts.accountId });
  if (!account.configured) {
    throw new Error(`XMPP is not configured for account "${account.accountId}" (need jid in channels.xmpp).`);
  }
  const parsed = parseXmppTarget(to);
  if (!parsed) {
    throw new Error(`Invalid XMPP target: ${to}`);
  }
  const target = formatXmppTarget(parsed);
  opts.abortSignal?.throwIfAborted();
  const { client, owned } = await openClient(account, opts.abortSignal);
  try {
    if (parsed.kind === "group") {
      await effect.initiate(async () => {
        opts.abortSignal?.throwIfAborted();
        await client.joinRoom(parsed.jid);
      });
    }
    await opts.onPlatformSendDispatch?.();
    const sent = await effect.initiate(() =>
      sendXmppFile({
        client,
        to: parsed.jid,
        type: parsed.kind === "group" ? "groupchat" : "chat",
        mediaUrl,
        settings: resolveXmppMediaSettings(account.config),
        ...(opts.localRoots ? { localRoots: opts.localRoots } : {}),
        ...(opts.readFile ? { readFile: opts.readFile } : {}),
        ...(opts.abortSignal ? { abortSignal: opts.abortSignal } : {}),
      }),
    );
    getOptionalXmppRuntime()?.channel.activity.record({
      channel: "xmpp",
      accountId: account.accountId,
      direction: "outbound",
    });
    return {
      messageId: sent.messageId,
      target,
      receipt: createMessageReceiptFromOutboundResults({
        results: [{ channel: "xmpp", messageId: sent.messageId, conversationId: target }],
        kind: "media",
      }),
    };
  } finally {
    if (owned) {
      await client.quit("sent");
    }
  }
}

export async function sendMessageXmpp(to: string, text: string, opts: SendXmppOptions): Promise<SendXmppResult> {
  const result = (await sendXmppMessages(to, text, opts))[0];
  if (!result) {
    throw new Error("Message must be non-empty for XMPP sends");
  }
  return result;
}
