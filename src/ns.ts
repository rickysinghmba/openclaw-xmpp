/** XML namespaces used by the plugin. */
export const NS = {
  muc: "http://jabber.org/protocol/muc",
  mucUser: "http://jabber.org/protocol/muc#user",
  mucOwner: "http://jabber.org/protocol/muc#owner",
  chatStates: "http://jabber.org/protocol/chatstates",
  delay: "urn:xmpp:delay",
  stanzaId: "urn:xmpp:sid:0",
  oob: "jabber:x:oob",
  reply: "urn:xmpp:reply:0",
  carbons: "urn:xmpp:carbons:2",
  forward: "urn:xmpp:forward:0",
  receipts: "urn:xmpp:receipts",
  noStore: "urn:xmpp:hints",
} as const;
