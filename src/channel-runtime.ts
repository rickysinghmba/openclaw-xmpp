// Runtime-only helpers, loaded lazily so plugin discovery does not open sockets
// or pull in the XMPP client.
export { monitorXmppProvider } from "./monitor.js";
export { sendMessageXmpp } from "./send.js";
