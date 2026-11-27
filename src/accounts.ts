import { resolveAccountWithDefaultFallback } from "openclaw/plugin-sdk/account-core";
import { createAccountListHelpers } from "openclaw/plugin-sdk/account-helpers";
import { DEFAULT_ACCOUNT_ID, normalizeAccountId } from "openclaw/plugin-sdk/account-id";
import { parseOptionalDelimitedEntries } from "openclaw/plugin-sdk/channel-core";
import { isTruthyEnvValue } from "openclaw/plugin-sdk/runtime-env";
import { tryReadSecretFileSync } from "openclaw/plugin-sdk/secret-file-runtime";
import { resolveSecretInputString } from "openclaw/plugin-sdk/secret-input";
import { normalizeOptionalString } from "openclaw/plugin-sdk/string-coerce-runtime";
import { normalizeXmppRoomEntry, toBareJid } from "./normalize.js";
import type { CoreConfig, XmppAccountConfig } from "./types.js";

type CredentialUnavailableDiagnostic = unknown;

export type ResolvedXmppAccount = {
  accountId: string;
  enabled: boolean;
  name?: string;
  configured: boolean;
  /** The bot's bare JID. */
  jid: string;
  domain: string;
  localpart: string;
  /** Explicit server URI, if configured; otherwise the JID's domain is resolved. */
  service?: string;
  resource: string;
  /** Nickname used when joining rooms. */
  nick: string;
  rooms: string[];
  allowPlaintext: boolean;
  password: string;
  passwordSource: "env" | "passwordFile" | "config" | "none";
  tokenStatus?: "available" | "configured_unavailable" | "missing";
  credentialDiagnostics?: CredentialUnavailableDiagnostic[];
  config: XmppAccountConfig;
};

const {
  listAccountIds: listXmppAccountIds,
  resolveDefaultAccountId: resolveDefaultXmppAccountId,
  resolveAccountConfig: mergeXmppAccountConfig,
} = createAccountListHelpers<XmppAccountConfig>("xmpp", {
  normalizeAccountId,
  omitKeys: ["defaultAccount"],
  hasImplicitDefaultAccount: (cfg) =>
    Boolean(cfg.channels?.xmpp?.jid?.trim() || process.env.XMPP_JID?.trim()),
});
export { listXmppAccountIds, resolveDefaultXmppAccountId };

function resolvePassword(accountId: string, merged: XmppAccountConfig) {
  const configPassword = resolveSecretInputString({
    value: merged.password,
    path: `channels.xmpp.accounts.${accountId}.password`,
    mode: "inspect",
  });
  if (configPassword.status === "configured_unavailable") {
    return { password: "", source: "config" as const, unavailable: true };
  }

  if (accountId === DEFAULT_ACCOUNT_ID) {
    const envPassword = process.env.XMPP_PASSWORD?.trim();
    if (envPassword) {
      return { password: envPassword, source: "env" as const };
    }
  }

  if (merged.passwordFile?.trim()) {
    let diagnostic: CredentialUnavailableDiagnostic | undefined;
    const password = tryReadSecretFileSync(merged.passwordFile, "XMPP password file", {
      rejectSymlink: true,
      credentialDiagnostic: {
        configPath: `channels.xmpp.accounts.${accountId}.passwordFile`,
        report: (value) => {
          diagnostic = value;
        },
      },
    });
    if (password) {
      return { password, source: "passwordFile" as const };
    }
    return { password: "", source: "passwordFile" as const, diagnostic };
  }

  if (configPassword.status === "available") {
    return { password: configPassword.value, source: "config" as const };
  }

  return { password: "", source: "none" as const };
}

function uniqueRooms(entries: readonly string[] | undefined): string[] {
  const rooms = new Set<string>();
  for (const entry of entries ?? []) {
    const room = normalizeXmppRoomEntry(entry);
    if (room && room !== "*") {
      rooms.add(room);
    }
  }
  return [...rooms];
}

export function resolveXmppAccount(params: {
  cfg: CoreConfig;
  accountId?: string | null;
}): ResolvedXmppAccount {
  const baseEnabled = params.cfg.channels?.xmpp?.enabled !== false;

  const resolve = (accountId: string) => {
    const merged = mergeXmppAccountConfig(params.cfg, accountId);
    const accountEnabled = merged.enabled !== false;
    const enabled = baseEnabled && accountEnabled;
    const isDefault = accountId === DEFAULT_ACCOUNT_ID;

    const jid =
      toBareJid(merged.jid ?? "") || (isDefault ? toBareJid(process.env.XMPP_JID ?? "") : "");
    const [localpart = "", domain = ""] = jid ? jid.split("@") : [];
    const service =
      normalizeOptionalString(merged.service) ??
      (isDefault ? normalizeOptionalString(process.env.XMPP_SERVICE) : undefined);
    const resource =
      normalizeOptionalString(merged.resource) ??
      (isDefault ? normalizeOptionalString(process.env.XMPP_RESOURCE) : undefined) ??
      "openclaw";
    const nick =
      normalizeOptionalString(merged.nick) ??
      (isDefault ? normalizeOptionalString(process.env.XMPP_NICK) : undefined) ??
      (localpart || "openclaw");
    const envRooms = isDefault ? parseOptionalDelimitedEntries(process.env.XMPP_ROOMS) : undefined;
    const rooms = uniqueRooms(merged.rooms ?? envRooms);
    const allowPlaintext =
      typeof merged.allowPlaintext === "boolean"
        ? merged.allowPlaintext
        : isDefault && process.env.XMPP_ALLOW_PLAINTEXT
          ? isTruthyEnvValue(process.env.XMPP_ALLOW_PLAINTEXT)
          : false;

    const passwordResolution = resolvePassword(accountId, merged);
    const diagnostics = [passwordResolution.diagnostic].filter(
      (diagnostic): diagnostic is CredentialUnavailableDiagnostic => Boolean(diagnostic),
    );

    const config: XmppAccountConfig = {
      ...merged,
      jid,
      rooms,
      nick,
      resource,
      ...(service ? { service } : {}),
    };

    return {
      accountId,
      enabled,
      name: normalizeOptionalString(merged.name),
      configured: Boolean(jid),
      jid,
      domain,
      localpart,
      ...(service ? { service } : {}),
      resource,
      nick,
      rooms,
      allowPlaintext,
      password: passwordResolution.password,
      passwordSource: passwordResolution.source,
      tokenStatus:
        diagnostics.length > 0 || passwordResolution.unavailable
          ? "configured_unavailable"
          : passwordResolution.password
            ? "available"
            : "missing",
      ...(diagnostics.length > 0 ? { credentialDiagnostics: diagnostics } : {}),
      config,
    } satisfies ResolvedXmppAccount;
  };

  return resolveAccountWithDefaultFallback({
    accountId: params.accountId,
    normalizeAccountId,
    resolvePrimary: resolve,
    hasCredential: (account) => account.configured,
    resolveDefaultAccountId: () => resolveDefaultXmppAccountId(params.cfg),
  });
}

export function listEnabledXmppAccounts(cfg: CoreConfig): ResolvedXmppAccount[] {
  return listXmppAccountIds(cfg)
    .map((accountId) => resolveXmppAccount({ cfg, accountId }))
    .filter((account) => account.enabled);
}
