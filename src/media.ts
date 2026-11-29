import type { XmppAccountConfig } from "./types.js";

/** Default cap for one attachment, in either direction. */
export const XMPP_MEDIA_DEFAULT_MAX_BYTES = 20 * 1024 * 1024;
/** Hard ceiling for the configurable cap. */
export const XMPP_MEDIA_MAX_BYTES_CEILING = 100 * 1024 * 1024;
/** Attachments read from one message. Clients send one file per message. */
export const XMPP_MEDIA_MAX_ATTACHMENTS = 4;
const MAX_URL_LENGTH = 2_048;

export type XmppMediaSettings = {
  enabled: boolean;
  maxBytes: number;
  /** Hostnames on a private network (or this machine) that files may be fetched from or uploaded to. */
  privateHosts: string[];
};

export function resolveXmppMediaSettings(config: Pick<XmppAccountConfig, "media"> | undefined): XmppMediaSettings {
  const media = config?.media;
  const requested = typeof media?.maxBytes === "number" && Number.isFinite(media.maxBytes) ? media.maxBytes : undefined;
  const maxBytes =
    requested !== undefined && requested > 0
      ? Math.min(Math.floor(requested), XMPP_MEDIA_MAX_BYTES_CEILING)
      : XMPP_MEDIA_DEFAULT_MAX_BYTES;
  const privateHosts = [
    ...new Set(
      (media?.privateHosts ?? [])
        .map((host) => String(host).trim().toLowerCase())
        .filter((host) => /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host)),
    ),
  ];
  return { enabled: media?.enabled !== false, maxBytes, privateHosts };
}

/**
 * An attachment link the plugin is willing to fetch or hand to a client: https only,
 * no credentials in the address, and of a sane length. Encrypted `aesgcm://` links
 * (OMEMO) and anything else are left as text.
 */
export function parseAttachmentUrl(value: string | undefined | null): URL | undefined {
  const text = String(value ?? "").trim();
  if (!text || text.length > MAX_URL_LENGTH || /\s/.test(text)) {
    return undefined;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return undefined;
  }
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password) {
    return undefined;
  }
  return url;
}

/** Keeps the attachment links worth fetching, in order, without duplicates. */
export function selectAttachmentUrls(candidates: readonly string[]): string[] {
  const selected: string[] = [];
  for (const candidate of candidates) {
    const url = parseAttachmentUrl(candidate);
    if (url && !selected.includes(url.href)) {
      selected.push(url.href);
    }
    if (selected.length >= XMPP_MEDIA_MAX_ATTACHMENTS) {
      break;
    }
  }
  return selected;
}

/** Removes links that were turned into attachments from the message text. */
export function stripAttachmentUrls(text: string, urls: readonly string[]): string {
  let result = text;
  for (const url of urls) {
    result = result.split(url).join("");
  }
  return result
    .split("\n")
    .map((line) => line.trimEnd())
    .filter((line, index, lines) => line !== "" || (index > 0 && lines[index - 1] !== ""))
    .join("\n")
    .trim();
}

/** The last path segment of a link, decoded, for use as a file name hint. */
export function fileNameFromUrl(value: string): string | undefined {
  try {
    const segment = new URL(value).pathname.split("/").filter(Boolean).pop();
    if (!segment) {
      return undefined;
    }
    const decoded = decodeURIComponent(segment).replace(/[\u0000-\u001f\\/]/g, "_").trim();
    return decoded ? decoded.slice(0, 200) : undefined;
  } catch {
    return undefined;
  }
}

/** A file name that is safe to put in an upload request. */
export function sanitizeUploadFileName(name: string | undefined, fallback: string): string {
  const cleaned = String(name ?? "")
    .replace(/[\u0000-\u001f\\/:*?"<>|]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

/** SSRF policy for media requests: private-network hosts are reachable only when listed. */
export function mediaSsrfPolicy(settings: XmppMediaSettings): { allowedHostnames: string[] } | undefined {
  return settings.privateHosts.length > 0 ? { allowedHostnames: [...settings.privateHosts] } : undefined;
}
