import type { XmppClient } from "./client.js";

// The running monitor's connection per account. Outbound sends reuse it so a
// reply does not open (and authenticate) a second session with the server.
const liveClients = new Map<string, XmppClient>();

export function setLiveXmppClient(accountId: string, client: XmppClient | null): void {
  if (client) {
    liveClients.set(accountId, client);
  } else {
    liveClients.delete(accountId);
  }
}

export function clearLiveXmppClient(accountId: string, client: XmppClient): void {
  if (liveClients.get(accountId) === client) {
    liveClients.delete(accountId);
  }
}

export function getLiveXmppClient(accountId: string): XmppClient | undefined {
  const client = liveClients.get(accountId);
  return client?.isReady() ? client : undefined;
}
