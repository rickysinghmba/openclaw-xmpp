// Copies the channel config JSON Schema and UI hints from the built zod schema
// into openclaw.plugin.json#channelConfigs, so OpenClaw can validate and render
// channels.xmpp before the plugin runtime loads. Run after `tsc`.
import { readFileSync, writeFileSync } from "node:fs";
import { XmppChannelConfigSchema } from "../dist/config-schema.js";

const path = new URL("../openclaw.plugin.json", import.meta.url);
const manifest = JSON.parse(readFileSync(path, "utf8"));
const { $schema: _ignored, ...schema } = XmppChannelConfigSchema.schema;
manifest.channelConfigs = {
  xmpp: {
    schema,
    uiHints: XmppChannelConfigSchema.uiHints,
    label: "XMPP",
    description: "XMPP (Jabber): direct messages and group chat rooms from any XMPP client.",
  },
};
writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`);
console.log("openclaw.plugin.json: channelConfigs.xmpp updated");
