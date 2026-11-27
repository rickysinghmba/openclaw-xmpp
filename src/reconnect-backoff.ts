import { computeBackoff } from "openclaw/plugin-sdk/runtime-env";

// Same policy as OpenClaw's IRC channel: start at one second so an ordinary network blip
// recovers quickly, then back off so a server that drops every connection cannot
// drive a tight loop.
const XMPP_RECONNECT_BACKOFF = {
  initialMs: 1_000,
  maxMs: 30_000,
  factor: 2,
  jitter: 0.2,
} as const;
// Only a connection that stayed up this long counts as healthy and resets the backoff. A peer
// that registers successfully and is dropped immediately must keep growing the delay.
const XMPP_RECONNECT_STABLE_MS = 60_000;

export function createXmppReconnectBackoff() {
  let attempt = 0;
  let connectedAt: number | undefined;
  return {
    markConnected: () => {
      connectedAt = Date.now();
    },
    nextDelayMs: () => {
      if (connectedAt !== undefined && Date.now() - connectedAt >= XMPP_RECONNECT_STABLE_MS) {
        attempt = 0;
      }
      // The next delay is owed to whichever connection ends now; a failed connect attempt must
      // not inherit the uptime of an earlier connection.
      connectedAt = undefined;
      attempt += 1;
      return computeBackoff(XMPP_RECONNECT_BACKOFF, attempt);
    },
  };
}
