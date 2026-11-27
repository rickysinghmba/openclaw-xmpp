import {
  collectSimpleChannelFieldAssignments,
  createChannelSecretContract,
} from "openclaw/plugin-sdk/channel-secret-basic-runtime";

export const channelSecrets = createChannelSecretContract({
  channelKey: "xmpp",
  account: ["password"],
  channel: ["password"],
  collect(params) {
    collectSimpleChannelFieldAssignments({
      ...params,
      field: "password",
      topInactiveReason: "no enabled account inherits this top-level XMPP password.",
      accountInactiveReason: "XMPP account is disabled.",
    });
  },
});

export const { secretTargetRegistryEntries, collectRuntimeConfigAssignments } = channelSecrets;
