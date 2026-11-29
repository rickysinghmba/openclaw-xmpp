import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseSaslMechanism } from "../dist/client.js";
import { XmppChannelConfigSchema } from "../dist/config-schema.js";
import {
  fileNameFromUrl,
  mediaSsrfPolicy,
  parseAttachmentUrl,
  resolveXmppMediaSettings,
  sanitizeUploadFileName,
  selectAttachmentUrls,
  stripAttachmentUrls,
} from "../dist/media.js";
import { buildNickMentionRegex } from "../dist/mention.js";
import { isLoopbackAddress, validateService } from "../dist/net-utils.js";
import {
  normalizeXmppAllowEntry,
  normalizeXmppMessagingTarget,
  normalizeXmppRoomEntry,
  parseXmppTarget,
  toBareJid,
} from "../dist/normalize.js";
import { projectXmppStanza, resolveXmppEventId, XMPP_MAX_BODY_CHARS } from "../dist/xmpp-ingress.js";

test("bare JIDs are lowercased and lose their resource", () => {
  assert.equal(toBareJid("Alice@Example.ORG/phone"), "alice@example.org");
  assert.equal(toBareJid(" bob@example.org "), "bob@example.org");
  for (const bad of ["", "example.org", "@example.org", "alice@", "a b@example.org", "alice@exa mple.org", "x\u0000@y"]) {
    assert.equal(toBareJid(bad), "", JSON.stringify(bad));
  }
});

test("targets parse to direct chats or rooms", () => {
  assert.deepEqual(parseXmppTarget("alice@example.org"), { kind: "direct", jid: "alice@example.org" });
  assert.deepEqual(parseXmppTarget("xmpp:Alice@example.org/laptop"), { kind: "direct", jid: "alice@example.org" });
  assert.deepEqual(parseXmppTarget("user:alice@example.org"), { kind: "direct", jid: "alice@example.org" });
  for (const room of [
    "room:team@conference.example.org",
    "channel:team@conference.example.org",
    "group:Team@Conference.example.org",
    "xmpp:team@conference.example.org?join",
  ]) {
    assert.deepEqual(parseXmppTarget(room), { kind: "group", jid: "team@conference.example.org" }, room);
  }
  assert.equal(parseXmppTarget("not an address"), undefined);
  assert.equal(normalizeXmppMessagingTarget("xmpp:team@conference.example.org?join"), "room:team@conference.example.org");
  assert.equal(normalizeXmppMessagingTarget("Alice@Example.org"), "alice@example.org");
});

test("allowlist and room entries normalize", () => {
  assert.equal(normalizeXmppAllowEntry("xmpp:Alice@Example.org"), "alice@example.org");
  assert.equal(normalizeXmppAllowEntry("*"), "*");
  assert.equal(normalizeXmppAllowEntry("room:team@conference.example.org"), "");
  assert.equal(normalizeXmppAllowEntry("alice"), "");
  assert.equal(normalizeXmppRoomEntry("Team@Conference.example.org"), "team@conference.example.org");
  assert.equal(normalizeXmppRoomEntry("room:team@conference.example.org"), "team@conference.example.org");
  assert.equal(normalizeXmppRoomEntry("*"), "*");
  assert.equal(normalizeXmppRoomEntry("team"), null);
});

test("loopback detection and service validation", () => {
  for (const host of ["localhost", "127.0.0.1", "127.9.8.7", "::1", "[::1]", "::ffff:127.0.0.1", "xmpp.localhost"]) {
    assert.equal(isLoopbackAddress(host), true, host);
  }
  for (const host of ["example.org", "10.0.0.2", "192.168.1.4", "128.0.0.1", "::ffff:10.0.0.1", undefined]) {
    assert.equal(isLoopbackAddress(host), false, String(host));
  }
  validateService(undefined);
  validateService("xmpp://chat.example.org:5222");
  validateService("xmpps://chat.example.org:5223");
  assert.throws(() => validateService("wss://chat.example.org/ws"), /Unsupported XMPP service/);
  assert.throws(() => validateService("not a url"), /Invalid XMPP service/);
});

test("the password is never sent unencrypted to another machine", () => {
  const mechanisms = ["SCRAM-SHA-256", "SCRAM-SHA-1", "PLAIN"];
  assert.equal(chooseSaslMechanism({ mechanisms, encrypted: true, remoteAddress: "203.0.113.5", allowPlaintext: false }), "SCRAM-SHA-1");
  assert.equal(chooseSaslMechanism({ mechanisms, encrypted: false, remoteAddress: "127.0.0.1", allowPlaintext: false }), "SCRAM-SHA-1");
  assert.throws(
    () => chooseSaslMechanism({ mechanisms, encrypted: false, remoteAddress: "203.0.113.5", allowPlaintext: false }),
    /refusing to send the password unencrypted/,
  );
  assert.equal(chooseSaslMechanism({ mechanisms: ["PLAIN"], encrypted: false, remoteAddress: "203.0.113.5", allowPlaintext: true }), "PLAIN");
  assert.throws(
    () => chooseSaslMechanism({ mechanisms: ["SCRAM-SHA-256"], encrypted: true, remoteAddress: "203.0.113.5", allowPlaintext: false }),
    /no supported login method/,
  );
});

test("nickname mentions match whole words only", () => {
  const regex = buildNickMentionRegex("claw");
  assert.ok(regex);
  for (const text of ["claw: hi", "hey Claw, what's up", "ping claw", "(claw)"]) {
    assert.equal(regex.test(text), true, text);
  }
  for (const text of ["clawed", "lobsterclaw", "claw_bot", "openclaw"]) {
    assert.equal(regex.test(text), false, text);
  }
  assert.equal(buildNickMentionRegex("bot.v2")?.test("bot.v2 help"), true);
  assert.equal(buildNickMentionRegex("bot.v2")?.test("botxv2 help"), false);
  assert.equal(buildNickMentionRegex("  "), null);
});

const BOT = "bot@example.org/openclaw";

function project(stanzaXml: string, extra: { occupantJid?: string } = {}) {
  return projectXmppStanza({ stanzaXml, connectedJid: BOT, connectedNick: "claw", ...extra });
}

test("direct messages project to the sender's bare JID", () => {
  const result = project(
    `<message from="Alice@Example.org/phone" to="${BOT}" type="chat" id="m1"><body>hello there</body></message>`,
  );
  assert.equal(result.kind, "message");
  assert.ok(result.kind === "message");
  assert.equal(result.laneKey, "direct:alice@example.org");
  assert.deepEqual(result.message, {
    target: "alice@example.org",
    senderJid: "alice@example.org",
    senderName: "alice@example.org",
    text: "hello there",
    isGroup: false,
    stanzaId: "m1",
  });
});

test("room messages project to the room, with the occupant's real JID when known", () => {
  const xml = `<message from="Team@conference.example.org/Alice" type="groupchat" id="c1"><body>claw: status?</body><stanza-id xmlns="urn:xmpp:sid:0" by="team@conference.example.org" id="srv-9"/></message>`;
  const result = project(xml, { occupantJid: "alice@example.org" });
  assert.ok(result.kind === "message");
  assert.equal(result.laneKey, "group:team@conference.example.org");
  assert.equal(result.message.target, "room:team@conference.example.org");
  assert.equal(result.message.roomJid, "team@conference.example.org");
  assert.equal(result.message.senderJid, "alice@example.org");
  assert.equal(result.message.senderName, "Alice");
  assert.equal(result.message.stanzaId, "srv-9");
  // Anonymous room: no real JID.
  const anonymous = project(xml);
  assert.ok(anonymous.kind === "message");
  assert.equal(anonymous.message.senderJid, undefined);
});

test("echoes, history, system and empty messages are ignored", () => {
  const cases: Array<[string, string]> = [
    [`<message from="team@conference.example.org/claw" type="groupchat"><body>my own reply</body></message>`, "own room echo"],
    [
      `<message from="team@conference.example.org/alice" type="groupchat"><body>old</body><delay xmlns="urn:xmpp:delay" stamp="2026-01-01T00:00:00Z"/></message>`,
      "room history",
    ],
    [`<message from="team@conference.example.org" type="groupchat"><body>topic changed</body></message>`, "room system message"],
    [`<message from="alice@example.org/phone" type="chat"><composing xmlns="http://jabber.org/protocol/chatstates"/></message>`, "empty body"],
    [`<message from="${BOT}" type="chat"><body>note to self</body></message>`, "own message"],
    [
      `<message from="team@conference.example.org/alice" type="chat"><body>psst</body><x xmlns="http://jabber.org/protocol/muc#user"/></message>`,
      "private room message",
    ],
    [`<message from="news.example.org" type="headline"><body>alert</body></message>`, "message type headline"],
  ];
  for (const [xml, reason] of cases) {
    assert.deepEqual(project(xml), { kind: "ignore", reason }, reason);
  }
});

test("attachment links are added to the text and long bodies are cut", () => {
  const withOob = project(
    `<message from="alice@example.org/p" type="chat"><body>look</body><x xmlns="jabber:x:oob"><url>https://files.example.org/a.jpg</url></x></message>`,
  );
  assert.ok(withOob.kind === "message");
  assert.equal(withOob.message.text, "look\nhttps://files.example.org/a.jpg");
  const long = "x".repeat(XMPP_MAX_BODY_CHARS + 50);
  const cut = project(`<message from="alice@example.org/p" type="chat"><body>${long}</body></message>`);
  assert.ok(cut.kind === "message");
  assert.ok(cut.message.text.endsWith("[message truncated]"));
  assert.ok(cut.message.text.length < long.length);
});

test("invalid rows are rejected as payload errors", () => {
  assert.throws(() => project("<message"), /valid XML/);
  assert.throws(() => project(`<presence from="alice@example.org"/>`), /not a message stanza/);
});

test("server stanza ids become durable event ids", () => {
  const dm = `<message from="alice@example.org/p" type="chat"><body>hi</body><stanza-id xmlns="urn:xmpp:sid:0" by="bot@example.org" id="arch-1"/></message>`;
  assert.equal(resolveXmppEventId(dm, BOT, () => "local"), "sid:bot@example.org:arch-1");
  const room = `<message from="team@conference.example.org/alice" type="groupchat"><body>hi</body><stanza-id xmlns="urn:xmpp:sid:0" by="team@conference.example.org" id="r-7"/></message>`;
  assert.equal(resolveXmppEventId(room, BOT, () => "local"), "sid:team@conference.example.org:r-7");
  // A stanza-id claimed by someone else (spoofable by the sender) is not trusted.
  const spoofed = `<message from="alice@example.org/p" type="chat"><body>hi</body><stanza-id xmlns="urn:xmpp:sid:0" by="alice@example.org" id="x"/></message>`;
  assert.equal(resolveXmppEventId(spoofed, BOT, () => "local"), "local");
  assert.equal(resolveXmppEventId("<broken", BOT, () => "local"), "local");
});

test("room config rejects toolsBySender, which this plugin does not enforce", () => {
  const runtime = (XmppChannelConfigSchema as unknown as { runtime: { safeParse(v: unknown): { success: boolean } } }).runtime;
  const base = { jid: "bot@example.org", groups: { "team@conference.example.org": { requireMention: true, tools: { allow: ["read"] } } } };
  assert.equal(runtime.safeParse(base).success, true);
  const withSender = {
    jid: "bot@example.org",
    groups: { "team@conference.example.org": { toolsBySender: { "alice@example.org": { allow: ["exec"] } } } },
  };
  assert.equal(runtime.safeParse(withSender).success, false);
});

test("attached files are listed separately from the text", () => {
  const withFile = projectXmppStanza({
    stanzaXml:
      '<message from="alice@example.org/phone" type="chat" id="m1"><body>https://upload.example.org/a/voice.ogg</body>' +
      '<x xmlns="jabber:x:oob"><url>https://upload.example.org/a/voice.ogg</url></x></message>',
    connectedJid: "bot@example.org/openclaw",
    connectedNick: "claw",
  });
  assert.equal(withFile.kind, "message");
  if (withFile.kind === "message") {
    assert.deepEqual(withFile.message.attachmentUrls, ["https://upload.example.org/a/voice.ogg"]);
    assert.equal(withFile.message.text, "https://upload.example.org/a/voice.ogg");
  }
  const plain = projectXmppStanza({
    stanzaXml: '<message from="alice@example.org/phone" type="chat"><body>see https://example.org/page</body></message>',
    connectedJid: "bot@example.org/openclaw",
    connectedNick: "claw",
  });
  // A link typed into the text is not an attachment and is never fetched.
  assert.equal(plain.kind === "message" ? plain.message.attachmentUrls : "x", undefined);
});

test("only https links without credentials are treated as attachments", () => {
  assert.ok(parseAttachmentUrl("https://upload.example.org/a/b.ogg"));
  for (const bad of [
    "http://upload.example.org/a.ogg",
    "aesgcm://upload.example.org/a.ogg#key",
    "file:///etc/passwd",
    "https://user:pass@upload.example.org/a.ogg",
    "https://upload.example.org/a b.ogg",
    "javascript:alert(1)",
    "not a link",
    "",
    `https://upload.example.org/${"a".repeat(3000)}`,
  ]) {
    assert.equal(parseAttachmentUrl(bad), undefined, bad);
  }
  assert.deepEqual(
    selectAttachmentUrls([
      "https://a.example/1",
      "http://a.example/2",
      "https://a.example/1",
      "https://a.example/3",
      "https://a.example/4",
      "https://a.example/5",
      "https://a.example/6",
    ]),
    ["https://a.example/1", "https://a.example/3", "https://a.example/4", "https://a.example/5"],
  );
});

test("downloaded links are removed from the text the agent sees", () => {
  const url = "https://upload.example.org/a/voice.ogg";
  assert.equal(stripAttachmentUrls(url, [url]), "");
  assert.equal(stripAttachmentUrls(`listen to this\n${url}`, [url]), "listen to this");
  assert.equal(stripAttachmentUrls(`keep https://example.org/page\n${url}`, [url]), "keep https://example.org/page");
});

test("media settings have safe defaults and limits", () => {
  assert.deepEqual(resolveXmppMediaSettings(undefined), { enabled: true, maxBytes: 20 * 1024 * 1024, privateHosts: [] });
  assert.equal(resolveXmppMediaSettings({ media: { enabled: false } }).enabled, false);
  assert.equal(resolveXmppMediaSettings({ media: { maxBytes: 10 ** 12 } }).maxBytes, 100 * 1024 * 1024);
  assert.deepEqual(
    resolveXmppMediaSettings({ media: { privateHosts: ["Upload.Home.LAN", " localhost ", "bad host", "a/b", ""] } })
      .privateHosts,
    ["upload.home.lan", "localhost"],
  );
  assert.equal(mediaSsrfPolicy(resolveXmppMediaSettings(undefined)), undefined);
  assert.deepEqual(mediaSsrfPolicy(resolveXmppMediaSettings({ media: { privateHosts: ["localhost"] } })), {
    allowedHostnames: ["localhost"],
  });
});

test("file names from links and for uploads are made safe", () => {
  assert.equal(fileNameFromUrl("https://upload.example.org/abc/voice%20note.ogg?token=x"), "voice note.ogg");
  assert.equal(fileNameFromUrl("https://upload.example.org/abc/..%2F..%2Fetc%2Fpasswd"), ".._.._etc_passwd");
  assert.equal(fileNameFromUrl("https://upload.example.org/"), undefined);
  assert.equal(sanitizeUploadFileName("../../secret\n.txt", "file"), "_.._secret_.txt");
  assert.equal(sanitizeUploadFileName("", "file.ogg"), "file.ogg");
  assert.equal(sanitizeUploadFileName('a:b*c?"<>|.png', "file"), "a_b_c_____.png");
});

test("the config accepts media settings and rejects unknown ones", () => {
  const schema = (XmppChannelConfigSchema as unknown as { runtime: { safeParse(v: unknown): { success: boolean } } })
    .runtime;
  assert.equal(
    schema.safeParse({ jid: "bot@example.org", media: { enabled: true, maxBytes: 1000, privateHosts: ["localhost"] } })
      .success,
    true,
  );
  assert.equal(schema.safeParse({ jid: "bot@example.org", media: { allowEverything: true } }).success, false);
});
