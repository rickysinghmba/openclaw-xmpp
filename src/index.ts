import { defineChannelPluginEntry } from "openclaw/plugin-sdk/channel-core";
import { xmppPlugin } from "./channel.js";
import { setXmppRuntime } from "./runtime.js";

export default defineChannelPluginEntry({
  id: "xmpp",
  name: "XMPP (Jabber) Channel",
  description: "XMPP (Jabber) channel: chat with your agent from Conversations, Gajim, Monal, Dino or Snikket.",
  plugin: xmppPlugin,
  setRuntime: setXmppRuntime,
});
