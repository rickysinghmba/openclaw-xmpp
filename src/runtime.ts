import { createPluginRuntimeStore, type PluginRuntime } from "openclaw/plugin-sdk/runtime-store";

const {
  setRuntime: setXmppRuntime,
  getRuntime: getXmppRuntime,
  tryGetRuntime: getOptionalXmppRuntime,
} = createPluginRuntimeStore<PluginRuntime>({
  pluginId: "xmpp",
  errorMessage: "XMPP runtime not initialized",
});
export { getOptionalXmppRuntime, getXmppRuntime, setXmppRuntime };
