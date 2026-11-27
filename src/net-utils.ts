import { isIP } from "node:net";

const LOOPBACK_HOSTS = new Set(["localhost", "ip6-localhost", "ip6-loopback"]);

export function isLoopbackAddress(host: string | undefined): boolean {
  if (!host) {
    return false;
  }
  const value = host.replace(/^\[|\]$/g, "").toLowerCase();
  if (LOOPBACK_HOSTS.has(value) || value.endsWith(".localhost")) {
    return true;
  }
  if (value === "::1" || value === "::ffff:127.0.0.1") {
    return true;
  }
  const v4 = value.startsWith("::ffff:") ? value.slice("::ffff:".length) : value;
  return isIP(v4) === 4 && v4.startsWith("127.");
}

export function validateService(service: string | undefined): void {
  if (!service) {
    return;
  }
  let url: URL;
  try {
    url = new URL(service);
  } catch {
    throw new Error(`Invalid XMPP service "${service}". Use xmpp://host:5222 or xmpps://host:5223.`);
  }
  if (url.protocol !== "xmpp:" && url.protocol !== "xmpps:") {
    throw new Error(
      `Unsupported XMPP service "${service}". Use xmpp://host:5222 (STARTTLS) or xmpps://host:5223 (direct TLS).`,
    );
  }
}
