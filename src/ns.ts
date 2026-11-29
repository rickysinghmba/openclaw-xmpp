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
  httpUpload: "urn:xmpp:http:upload:0",
  discoInfo: "http://jabber.org/protocol/disco#info",
  discoItems: "http://jabber.org/protocol/disco#items",
  dataForms: "jabber:x:data",
} as const;
