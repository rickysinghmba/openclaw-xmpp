import { fetchWithSsrFGuard } from "openclaw/plugin-sdk/ssrf-runtime";
import type { XmppClient } from "./client.js";
import { mediaSsrfPolicy, parseAttachmentUrl, sanitizeUploadFileName, type XmppMediaSettings } from "./media.js";
import { getXmppRuntime } from "./runtime.js";

export type XmppFileSendResult = {
  messageId: string;
  /** The link other people fetch the file from. */
  url: string;
};

const EXTENSIONS: Record<string, string> = {
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "video/mp4": "mp4",
  "application/pdf": "pdf",
  "text/plain": "txt",
};

function uploadFileName(fileName: string | undefined, contentType: string | undefined): string {
  const extension = EXTENSIONS[String(contentType ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? ""];
  const fallback = extension ? `file.${extension}` : "file";
  const name = sanitizeUploadFileName(fileName, fallback);
  return extension && !name.includes(".") ? `${name}.${extension}` : name;
}

/**
 * Sends a file: loads it, uploads it to the server's upload service (XEP-0363), and
 * sends the link marked as an attachment so clients show the file, not a bare link.
 */
export async function sendXmppFile(params: {
  client: XmppClient;
  to: string;
  type: "chat" | "groupchat";
  /** A local path or a link, as OpenClaw hands it to channels. */
  mediaUrl: string;
  settings: XmppMediaSettings;
  localRoots?: readonly string[];
  readFile?: (filePath: string) => Promise<Buffer>;
  abortSignal?: AbortSignal;
}): Promise<XmppFileSendResult> {
  const { client, settings } = params;
  if (!settings.enabled) {
    throw new Error("Sending files over XMPP is turned off (channels.xmpp.media.enabled).");
  }
  const ssrfPolicy = mediaSsrfPolicy(settings);
  const loaded = await getXmppRuntime().media.loadWebMedia(params.mediaUrl, {
    maxBytes: settings.maxBytes,
    optimizeImages: false,
    ...(ssrfPolicy ? { ssrfPolicy } : {}),
    ...(params.localRoots ? { localRoots: params.localRoots } : {}),
    ...(params.readFile ? { readFile: params.readFile } : {}),
  });
  params.abortSignal?.throwIfAborted();
  const size = loaded.buffer.byteLength;
  if (size === 0) {
    throw new Error("The file to send is empty.");
  }
  if (size > settings.maxBytes) {
    throw new Error(`The file is larger than channels.xmpp.media.maxBytes (${settings.maxBytes} bytes).`);
  }
  const contentType = loaded.contentType?.split(";", 1)[0]?.trim() || "application/octet-stream";
  const slot = await client.requestUploadSlot({
    fileName: uploadFileName(loaded.fileName, contentType),
    size,
    contentType,
  });
  // Both links come from the account's own server. They must still be https, and a host
  // on a private network is only used when the operator listed it.
  if (!parseAttachmentUrl(slot.putUrl) || !parseAttachmentUrl(slot.getUrl)) {
    throw new Error("The XMPP upload service offered a link that is not https.");
  }
  params.abortSignal?.throwIfAborted();
  const upload = await fetchWithSsrFGuard({
    url: slot.putUrl,
    init: {
      method: "PUT",
      headers: { ...slot.headers, "Content-Type": contentType, "Content-Length": String(size) },
      body: new Uint8Array(loaded.buffer),
    },
    requireHttps: true,
    maxRedirects: 0,
    timeoutMs: 120_000,
    ...(params.abortSignal ? { signal: params.abortSignal } : {}),
    ...(ssrfPolicy ? { policy: ssrfPolicy } : {}),
  });
  try {
    if (!upload.response.ok) {
      throw new Error(`The XMPP upload service refused the file (HTTP ${upload.response.status}).`);
    }
  } finally {
    await upload.release();
  }
  if (!client.isReady()) {
    throw new Error("XMPP connection closed before the file could be sent");
  }
  // Clients show the file inline only when the body is exactly the link.
  const messageId = await client.sendMessage(params.to, params.type, slot.getUrl, { attachmentUrl: slot.getUrl });
  return { messageId, url: slot.getUrl };
}

/** True for a link that can be shown as text when a file cannot be uploaded. */
export function isShareableLink(mediaUrl: string): boolean {
  return /^https?:\/\//i.test(mediaUrl.trim());
}
