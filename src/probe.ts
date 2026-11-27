import { resolveXmppAccount } from "./accounts.js";
import { connectXmppClient } from "./client.js";
import { getLiveXmppClient } from "./live-clients.js";
import type { CoreConfig, XmppProbe } from "./types.js";

export async function probeXmpp(
  cfg: CoreConfig,
  opts?: { accountId?: string; timeoutMs?: number },
): Promise<XmppProbe> {
  const account = resolveXmppAccount({ cfg, accountId: opts?.accountId });
  const base: XmppProbe = {
    ok: false,
    jid: account.jid,
    ...(account.service ? { service: account.service } : {}),
  };

  if (!account.configured) {
    return { ...base, error: "missing jid" };
  }
  const live = getLiveXmppClient(account.accountId);
  if (live) {
    return { ...base, ok: true, encrypted: live.isEncrypted() };
  }
  if (!account.password) {
    return { ...base, error: "missing password" };
  }

  const started = performance.now();
  try {
    const client = await connectXmppClient({
      jid: account.jid,
      password: account.password,
      resource: `${account.resource}-probe`,
      ...(account.service ? { service: account.service } : {}),
      allowPlaintext: account.allowPlaintext,
      nick: account.nick,
      connectTimeoutMs: opts?.timeoutMs ?? 8000,
      pingIntervalMs: 0,
    });
    const elapsed = performance.now() - started;
    const encrypted = client.isEncrypted();
    await client.quit("probe");
    return { ...base, ok: true, encrypted, latencyMs: elapsed };
  } catch (err) {
    return {
      ...base,
      error: err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err),
    };
  }
}
