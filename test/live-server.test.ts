// Integration tests against a real XMPP server. They run when XMPP_TEST_ENV
// points at a file with XMPP_BOT_JID/XMPP_BOT_PASSWORD/XMPP_ALICE_JID/
// XMPP_ALICE_PASSWORD (and optionally XMPP_TEST_SERVICE, XMPP_TEST_MUC);
// otherwise they are skipped.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { client as rawClient, xml } from "@xmpp/client";
import { connectXmppClient, type XmppClient } from "../dist/client.js";
import { projectXmppStanza } from "../dist/xmpp-ingress.js";

const envFile = process.env.XMPP_TEST_ENV;
const env: Record<string, string> =
  envFile && existsSync(envFile)
    ? Object.fromEntries(
        readFileSync(envFile, "utf8")
          .split("\n")
          .filter((line) => line.includes("="))
          .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1).trim()]),
      )
    : {};
const skip = env.XMPP_BOT_JID ? false : "set XMPP_TEST_ENV to run live-server tests";
const service = env.XMPP_TEST_SERVICE ?? "xmpp://localhost:5222";
const muc = env.XMPP_TEST_MUC ?? "conference.localhost";

type Received = { stanzaXml: string; connectedJid: string; occupantJid?: string };

async function connect(who: "BOT" | "ALICE", received: Received[], nick: string, rooms: string[] = []) {
  return connectXmppClient({
    jid: env[`XMPP_${who}_JID`]!,
    password: env[`XMPP_${who}_PASSWORD`]!,
    resource: `test-${Math.random().toString(36).slice(2, 8)}`,
    service,
    nick,
    rooms,
    pingIntervalMs: 0,
    onMessage: (event: Received) => {
      received.push(event);
    },
  });
}

async function waitFor<T>(read: () => T | undefined, timeoutMs = 3000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const value = read();
    if (value !== undefined) {
      return value;
    }
    if (Date.now() - started > timeoutMs) {
      throw new Error("timed out waiting for stanza");
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("direct message round trip over an encrypted connection", { skip }, async (t) => {
  const botInbox: Received[] = [];
  const aliceInbox: Received[] = [];
  const bot = await connect("BOT", botInbox, "claw");
  const alice = await connect("ALICE", aliceInbox, "alice");
  t.after(async () => {
    await alice.quit();
    await bot.quit();
  });
  assert.equal(bot.isEncrypted(), true, "STARTTLS should be negotiated");
  assert.match(bot.jid, new RegExp(`^${env.XMPP_BOT_JID}/test-`));

  const marker = `ping ${Date.now()}`;
  await alice.sendMessage(env.XMPP_BOT_JID!, "chat", marker);
  const event = await waitFor(() => botInbox.find((e) => e.stanzaXml.includes(marker)));
  const projected = projectXmppStanza({ stanzaXml: event.stanzaXml, connectedJid: event.connectedJid, connectedNick: "claw" });
  assert.ok(projected.kind === "message");
  assert.equal(projected.message.senderJid, env.XMPP_ALICE_JID);
  assert.equal(projected.message.text, marker);

  await bot.sendChatState(env.XMPP_ALICE_JID!, "chat", "composing");
  const replyId = await bot.sendMessage(env.XMPP_ALICE_JID!, "chat", "pong", { replyTo: projected.message.stanzaId });
  const reply = await waitFor(() => aliceInbox.find((e) => e.stanzaXml.includes(replyId)));
  assert.match(reply.stanzaXml, /<body>pong<\/body>/);
  assert.match(reply.stanzaXml, /urn:xmpp:reply:0/);
});

test("room messages reach the bot with the occupant's real JID, and own echoes are ignored", { skip }, async (t) => {
  const room = `oc-test-${Date.now()}@${muc}`;
  const botInbox: Received[] = [];
  const aliceInbox: Received[] = [];
  const bot: XmppClient = await connect("BOT", botInbox, "claw", [room]);
  t.after(async () => {
    await alice?.quit();
    await bot.quit();
  });
  assert.equal(bot.isInRoom(room), true);
  const alice = await connect("ALICE", aliceInbox, "alice");
  await alice.joinRoom(room);

  await alice.sendMessage(room, "groupchat", "claw: what's the weather?");
  const event = await waitFor(() => botInbox.find((e) => e.stanzaXml.includes("what's the weather")));
  const projected = projectXmppStanza({
    stanzaXml: event.stanzaXml,
    connectedJid: event.connectedJid,
    connectedNick: "claw",
    ...(event.occupantJid ? { occupantJid: event.occupantJid } : {}),
  });
  assert.ok(projected.kind === "message");
  assert.equal(projected.message.target, `room:${room}`);
  assert.equal(projected.message.senderName, "alice");
  // The bot created the room, so as its owner it can see real JIDs.
  assert.equal(projected.message.senderJid, env.XMPP_ALICE_JID);

  await bot.sendMessage(room, "groupchat", "sunny");
  await waitFor(() => aliceInbox.find((e) => e.stanzaXml.includes("sunny")));
  const echo = await waitFor(() => botInbox.find((e) => e.stanzaXml.includes("sunny")));
  const echoProjection = projectXmppStanza({ stanzaXml: echo.stanzaXml, connectedJid: echo.connectedJid, connectedNick: "claw" });
  assert.deepEqual(echoProjection, { kind: "ignore", reason: "own room echo" });
});

test("a wrong password fails to connect", { skip }, async () => {
  await assert.rejects(
    connectXmppClient({
      jid: env.XMPP_BOT_JID!,
      password: "definitely-wrong",
      resource: "test-badpass",
      service,
      nick: "claw",
      pingIntervalMs: 0,
      connectTimeoutMs: 5000,
    }),
  );
});

test("a user pretending to be a room cannot reach the bot or borrow an allowlisted JID", { skip }, async (t) => {
  const botInbox: Received[] = [];
  const bot = await connect("BOT", botInbox, "claw");
  // Raw client so the attacker can send arbitrary stanzas.
  const [localpart, domain] = env.XMPP_ALICE_JID!.split("@");
  const attacker = rawClient({ service, domain, resource: "forge", username: localpart, password: env.XMPP_ALICE_PASSWORD });
  attacker.reconnect.stop();
  attacker.on("error", () => undefined);
  t.after(async () => {
    await attacker.stop().catch(() => undefined);
    await bot.quit();
  });
  await attacker.start();
  // Forged room presence claiming to be someone else, then a "groupchat" message
  // sent directly to the bot. Neither comes from a room the bot joined.
  await attacker.send(
    xml(
      "presence",
      { to: bot.jid },
      xml("x", { xmlns: "http://jabber.org/protocol/muc#user" }, xml("item", { jid: "boss@example.org", role: "participant" })),
    ),
  );
  await attacker.send(xml("message", { to: bot.jid, type: "groupchat" }, xml("body", {}, "claw: forged room message")));
  // A normal direct message afterwards proves delivery is working.
  await attacker.send(xml("message", { to: env.XMPP_BOT_JID!, type: "chat" }, xml("body", {}, "ordinary dm after forgery")));
  await waitFor(() => botInbox.find((e) => e.stanzaXml.includes("ordinary dm after forgery")));
  assert.equal(botInbox.some((e) => e.stanzaXml.includes("forged room message")), false);
  assert.equal(botInbox.some((e) => e.occupantJid === "boss@example.org"), false);
});

test("a file is uploaded to the server and arrives as an attachment", { skip }, async (t) => {
  const botInbox: Received[] = [];
  const aliceInbox: Received[] = [];
  const bot = await connect("BOT", botInbox, "claw");
  const alice = await connect("ALICE", aliceInbox, "alice");
  t.after(async () => {
    await bot.quit();
    await alice.quit();
  });

  const bytes = Buffer.from(`voice-note-${Math.random().toString(36).slice(2)}`);
  const slot = await alice.requestUploadSlot({ fileName: "voice note.ogg", size: bytes.byteLength, contentType: "audio/ogg" });
  assert.match(slot.putUrl, /^https:\/\//);
  assert.match(slot.getUrl, /^https:\/\//);
  for (const name of Object.keys(slot.headers)) {
    assert.ok(["Authorization", "Cookie", "Expires"].includes(name), name);
  }
  const put = await fetch(slot.putUrl, {
    method: "PUT",
    headers: { ...slot.headers, "Content-Type": "audio/ogg" },
    body: bytes,
  });
  assert.ok(put.ok, `upload failed with HTTP ${put.status}`);

  await alice.sendMessage(env.XMPP_BOT_JID!, "chat", slot.getUrl, { attachmentUrl: slot.getUrl });
  const event = await waitFor(() => botInbox.find((item) => item.stanzaXml.includes(slot.getUrl)));
  const projected = projectXmppStanza({ stanzaXml: event.stanzaXml, connectedJid: bot.jid, connectedNick: "claw" });
  assert.equal(projected.kind, "message");
  if (projected.kind === "message") {
    assert.deepEqual(projected.message.attachmentUrls, [slot.getUrl]);
  }
  const fetched = await fetch(slot.getUrl);
  assert.ok(fetched.ok);
  assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), bytes);

  // The server enforces its size limit before any bytes are sent.
  await assert.rejects(
    alice.requestUploadSlot({ fileName: "huge.bin", size: 50 * 1024 * 1024, contentType: "application/octet-stream" }),
  );
});
