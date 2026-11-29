import { randomUUID } from "node:crypto";
import { client as createXmppEntity, xml } from "@xmpp/client";
import { isLoopbackAddress, validateService } from "./net-utils.js";
import { NS } from "./ns.js";

export { NS } from "./ns.js";
export { isLoopbackAddress, validateService } from "./net-utils.js";

type XmppElement = ReturnType<typeof xml>;
type XmppEntity = ReturnType<typeof createXmppEntity>;

export type XmppClientOptions = {
  jid: string;
  password: string;
  resource: string;
  /** Explicit server URI (xmpp://host:port or xmpps://host:port). Defaults to the JID's domain. */
  service?: string;
  /** Allow sending the password without TLS to a server that is not on loopback. */
  allowPlaintext?: boolean;
  /** Nickname used when joining rooms. */
  nick: string;
  rooms?: readonly string[];
  connectTimeoutMs?: number;
  /** Interval for XMPP pings; 0 disables them. Default 60 seconds. */
  pingIntervalMs?: number;
  abortSignal?: AbortSignal;
  /** Called with each inbound message stanza (serialized XML) that has a body. */
  onMessage?: (event: {
    stanzaXml: string;
    connectedJid: string;
    /** Real bare JID of a room occupant, when the room exposes it (non-anonymous rooms). */
    occupantJid?: string;
  }) => void | Promise<void>;
  onDisconnect?: () => void;
  onError?: (error: Error) => void;
  onRoomJoinError?: (room: string, error: Error) => void;
};

export type XmppSendOptions = {
  /** Stanza id of the message being replied to (XEP-0461). */
  replyTo?: string;
  /** Bare JID of the author of the message being replied to. */
  replyToAuthor?: string;
  /** Marks the message as a file: the link is added as out-of-band data (XEP-0066). */
  attachmentUrl?: string;
};

export type XmppUploadSlot = {
  /** Where to PUT the file. */
  putUrl: string;
  /** Where others can GET it afterwards. */
  getUrl: string;
  /** Headers the server asks to be sent with the PUT. */
  headers: Record<string, string>;
};

export type XmppClient = {
  /** Full JID bound by the server. */
  readonly jid: string;
  readonly nick: string;
  isReady(): boolean;
  isEncrypted(): boolean;
  /** Sends a chat (direct) or groupchat (room) message and returns its stanza id. */
  sendMessage(
    to: string,
    type: "chat" | "groupchat",
    body: string,
    options?: XmppSendOptions,
  ): Promise<string>;
  sendChatState(to: string, type: "chat" | "groupchat", state: "composing" | "paused" | "active"): Promise<void>;
  /**
   * Asks the server's upload service (XEP-0363) for a place to put a file.
   * Rejects when the server has no upload service or refuses the file.
   */
  requestUploadSlot(file: { fileName: string; size: number; contentType?: string }): Promise<XmppUploadSlot>;
  joinRoom(room: string): Promise<void>;
  isInRoom(room: string): boolean;
  quit(reason?: string): Promise<void>;
};

function entitySocket(entity: XmppEntity): { encrypted?: boolean; remoteAddress?: string } | undefined {
  const socket = (entity as unknown as { socket?: { socket?: unknown; encrypted?: boolean; remoteAddress?: string } })
    .socket;
  if (!socket) {
    return undefined;
  }
  // xmpp.js wraps the TLS socket for direct TLS; STARTTLS swaps in a node TLSSocket.
  const inner = socket.socket as { encrypted?: boolean; remoteAddress?: string } | undefined;
  return {
    encrypted: socket.encrypted === true || inner?.encrypted === true,
    remoteAddress: socket.remoteAddress ?? inner?.remoteAddress,
  };
}

function isEntityEncrypted(entity: XmppEntity): boolean {
  const socket = entitySocket(entity);
  return entity.isSecure() || socket?.encrypted === true;
}

/**
 * Picks the SASL mechanism, refusing to send a password over an unencrypted
 * stream to another machine. Loopback servers are allowed for local setups.
 */
export function chooseSaslMechanism(params: {
  mechanisms: readonly string[];
  encrypted: boolean;
  remoteAddress: string | undefined;
  allowPlaintext: boolean;
}): string {
  if (!params.encrypted && !isLoopbackAddress(params.remoteAddress) && !params.allowPlaintext) {
    throw new Error(
      "XMPP server did not offer TLS; refusing to send the password unencrypted (set allowPlaintext to override).",
    );
  }
  const mechanism =
    params.mechanisms.find((name) => name === "SCRAM-SHA-1") ??
    (params.mechanisms.includes("PLAIN") ? "PLAIN" : undefined);
  if (!mechanism) {
    throw new Error(`XMPP server offers no supported login method (offered: ${params.mechanisms.join(", ")}).`);
  }
  return mechanism;
}

const UPLOAD_HEADERS = ["Authorization", "Cookie", "Expires"] as const;

function errorFrom(value: unknown): Error {
  if (value instanceof Error) {
    if (!value.message) {
      // Socket errors such as ECONNREFUSED can arrive with an empty message.
      const code = (value as { code?: unknown }).code;
      const detail = typeof code === "string" && code ? code : value.name || "connection error";
      return Object.assign(new Error(detail), { cause: value });
    }
    return value;
  }
  return new Error(String(value));
}

/**
 * Connects, authenticates and binds a resource. Resolves once the bot is online
 * and has joined its configured rooms (room join failures are reported, not thrown).
 */
export async function connectXmppClient(options: XmppClientOptions): Promise<XmppClient> {
  const [localpart, domain] = options.jid.split("@");
  if (!localpart || !domain) {
    throw new Error(`Invalid XMPP address "${options.jid}". Use the form bot@example.org.`);
  }
  validateService(options.service);
  options.abortSignal?.throwIfAborted();

  const entity = createXmppEntity({
    service: options.service ?? domain,
    domain,
    resource: options.resource,
    timeout: options.connectTimeoutMs ?? 15_000,
    credentials: async (
      authenticate: (credentials: { username: string; password: string }, mechanism: string) => Promise<void>,
      mechanisms: string[],
      _fast: unknown,
      authEntity: XmppEntity,
    ) => {
      const mechanism = chooseSaslMechanism({
        mechanisms,
        encrypted: isEntityEncrypted(authEntity),
        remoteAddress: entitySocket(authEntity)?.remoteAddress,
        allowPlaintext: options.allowPlaintext === true,
      });
      await authenticate({ username: localpart, password: options.password }, mechanism);
    },
  });
  // Reconnection is owned by the channel monitor so each connection gets a fresh epoch.
  entity.reconnect.stop();
  // Stream Management (XEP-0198) is left off: xmpp.js 0.14 miscounts handled
  // stanzas against Prosody 13, which then closes the stream. Liveness comes
  // from XMPP pings instead, and the monitor reconnects with a fresh session.
  entity.prependListener("element", (element: XmppElement) => {
    if (element.is("features", "http://etherx.jabber.org/streams")) {
      element.children = element.children.filter(
        (child) => typeof child === "string" || !(child as XmppElement).is("sm", "urn:xmpp:sm:3"),
      );
    }
  });

  const joinedRooms = new Set<string>();
  // room/nick (lowercased room part) -> occupant's real bare JID, from room presence.
  const occupantJids = new Map<string, string>();
  const forgetRoomOccupants = (room: string) => {
    for (const key of occupantJids.keys()) {
      if (key.startsWith(`${room}/`)) {
        occupantJids.delete(key);
      }
    }
  };
  const occupantKey = (from: string) => {
    const slash = from.indexOf("/");
    return slash === -1 ? from.toLowerCase() : `${from.slice(0, slash).toLowerCase()}${from.slice(slash)}`;
  };
  const pendingJoins = new Map<string, { resolve: () => void; reject: (error: Error) => void }>();
  let online = false;
  let stopped = false;
  let boundJid = "";
  const pingTimerRef: { current?: ReturnType<typeof setInterval> } = {};

  const roomOf = (from: string) => from.split("/", 1)[0]?.toLowerCase() ?? "";

  entity.on("error", (error: unknown) => {
    options.onError?.(errorFrom(error));
  });

  entity.on("stanza", (stanza: XmppElement) => {
    if (stanza.is("presence")) {
      const from = String(stanza.attrs.from ?? "");
      const room = roomOf(from);
      const mucUser = stanza.getChild("x", NS.mucUser);
      // Only trust occupant data (including real JIDs) from rooms we are in or
      // joining. Anyone can send us a presence stanza that claims muc#user data.
      if (mucUser && (joinedRooms.has(room) || pendingJoins.has(room))) {
        const realJid = String(mucUser.getChild("item")?.attrs.jid ?? "").split("/", 1)[0]?.toLowerCase();
        if (stanza.attrs.type === "unavailable") {
          occupantJids.delete(occupantKey(from));
        } else if (realJid) {
          occupantJids.set(occupantKey(from), realJid);
        }
      }
      const pending = pendingJoins.get(room);
      if (!pending) {
        if (stanza.attrs.type === "unavailable" && joinedRooms.has(room)) {
          const status = stanza.getChild("x", NS.mucUser)?.getChildren("status") ?? [];
          if (status.some((child) => child.attrs.code === "110")) {
            joinedRooms.delete(room);
            forgetRoomOccupants(room);
          }
        }
        return;
      }
      if (stanza.attrs.type === "error") {
        pendingJoins.delete(room);
        const condition = stanza.getChild("error")?.children?.[0];
        const name = condition && typeof condition === "object" ? (condition as XmppElement).name : "error";
        pending.reject(new Error(`could not join ${room}: ${name}`));
        return;
      }
      const status = stanza.getChild("x", NS.mucUser)?.getChildren("status") ?? [];
      // Status 110 marks the presence that reflects our own occupant: the join is complete.
      if (status.some((child) => child.attrs.code === "110")) {
        pendingJoins.delete(room);
        joinedRooms.add(room);
        if (status.some((child) => child.attrs.code === "201")) {
          // We created the room: accept the default configuration (an "instant room")
          // so it unlocks for other occupants instead of waiting for a config form.
          void entity.iqCaller
            .request(
              xml(
                "iq",
                { type: "set", to: room },
                xml("query", { xmlns: NS.mucOwner }, xml("x", { xmlns: "jabber:x:data", type: "submit" })),
              ),
            )
            .catch((error: unknown) => options.onRoomJoinError?.(room, errorFrom(error)));
        }
        pending.resolve();
      }
      return;
    }
    if (!stanza.is("message") || !options.onMessage) {
      return;
    }
    const type = stanza.attrs.type ?? "normal";
    if (type === "error" || type === "headline") {
      return;
    }
    if (!stanza.getChildText("body") && !stanza.getChild("x", NS.oob)) {
      return;
    }
    const from = String(stanza.attrs.from ?? "");
    // Room traffic is accepted only from rooms the bot has joined: a groupchat
    // stanza from any other address (for example a user pretending to be a
    // room) is dropped, and so is a private message routed through a room.
    if (joinedRooms.has(roomOf(from)) ? type !== "groupchat" : type === "groupchat") {
      return;
    }
    const occupantJid = type === "groupchat" ? occupantJids.get(occupantKey(from)) : undefined;
    void Promise.resolve(
      options.onMessage({ stanzaXml: stanza.toString(), connectedJid: boundJid, ...(occupantJid ? { occupantJid } : {}) }),
    ).catch(
      (error: unknown) => options.onError?.(errorFrom(error)),
    );
  });

  entity.on("offline", () => {
    online = false;
  });

  entity.on("disconnect", () => {
    clearInterval(pingTimerRef.current);
    const wasOnline = online;
    online = false;
    joinedRooms.clear();
    occupantJids.clear();
    for (const [room, pending] of pendingJoins) {
      pending.reject(new Error(`disconnected before joining ${room}`));
    }
    pendingJoins.clear();
    if (wasOnline && !stopped) {
      options.onDisconnect?.();
    }
  });

  const onAbort = () => {
    void entity.stop().catch(() => undefined);
  };
  options.abortSignal?.addEventListener("abort", onAbort, { once: true });

  try {
    const address = await entity.start();
    boundJid = String(address);
  } catch (error) {
    options.abortSignal?.removeEventListener("abort", onAbort);
    await entity.stop().catch(() => undefined);
    throw errorFrom(error);
  }
  online = true;
  // Announce availability so the server delivers messages sent to the bare JID.
  await entity.send(xml("presence", {}, xml("priority", {}, "1")));

  // XMPP ping (XEP-0199) keeps NAT mappings open and detects dead connections.
  const pingIntervalMs = options.pingIntervalMs ?? 60_000;
  const pingTimer =
    pingIntervalMs > 0
      ? setInterval(() => {
          if (entity.status !== "online") {
            return;
          }
          entity.iqCaller
            .request(xml("iq", { type: "get", to: domain }, xml("ping", { xmlns: "urn:xmpp:ping" })), 20_000)
            .catch(() => {
              if (!stopped) {
                void entity.disconnect().catch(() => undefined);
              }
            });
        }, pingIntervalMs)
      : undefined;
  pingTimer?.unref?.();
  pingTimerRef.current = pingTimer;

  // The upload service is looked up once per connection (XEP-0030, XEP-0363).
  let uploadService: Promise<{ jid: string; maxFileSize?: number } | undefined> | undefined;
  const readUploadInfo = async (jid: string): Promise<{ jid: string; maxFileSize?: number } | undefined> => {
    const info = await entity.iqCaller.request(
      xml("iq", { type: "get", to: jid }, xml("query", { xmlns: NS.discoInfo })),
      15_000,
    );
    const query = info.getChild("query", NS.discoInfo);
    if (!query?.getChildren("feature").some((feature) => feature.attrs.var === NS.httpUpload)) {
      return undefined;
    }
    let maxFileSize: number | undefined;
    for (const form of query.getChildren("x", NS.dataForms)) {
      for (const field of form.getChildren("field")) {
        if (field.attrs.var === "max-file-size") {
          const value = Number(field.getChildText("value"));
          if (Number.isFinite(value) && value > 0) {
            maxFileSize = value;
          }
        }
      }
    }
    return { jid, ...(maxFileSize !== undefined ? { maxFileSize } : {}) };
  };
  const findUploadService = () => {
    uploadService ??= (async () => {
      const own = await readUploadInfo(domain).catch(() => undefined);
      if (own) {
        return own;
      }
      const items = await entity.iqCaller.request(
        xml("iq", { type: "get", to: domain }, xml("query", { xmlns: NS.discoItems })),
        15_000,
      );
      const jids = (items.getChild("query", NS.discoItems)?.getChildren("item") ?? [])
        .map((item) => String(item.attrs.jid ?? "").toLowerCase())
        // Only the server's own components are asked: an item elsewhere is not our upload service.
        .filter((jid) => jid && !jid.includes("@") && jid.endsWith(`.${domain.toLowerCase()}`))
        .slice(0, 20);
      for (const jid of jids) {
        const found = await readUploadInfo(jid).catch(() => undefined);
        if (found) {
          return found;
        }
      }
      return undefined;
    })().catch((error: unknown) => {
      uploadService = undefined;
      throw errorFrom(error);
    });
    return uploadService;
  };

  const client: XmppClient = {
    get jid() {
      return boundJid;
    },
    nick: options.nick,
    isReady: () => online && !stopped && entity.status === "online",
    isEncrypted: () => isEntityEncrypted(entity),
    async sendMessage(to, type, body, sendOptions) {
      if (!client.isReady()) {
        throw new Error("XMPP connection is not online");
      }
      const id = randomUUID();
      const children: XmppElement[] = [xml("body", {}, body), xml("active", { xmlns: NS.chatStates })];
      if (sendOptions?.replyTo) {
        children.push(
          xml("reply", {
            xmlns: NS.reply,
            id: sendOptions.replyTo,
            ...(sendOptions.replyToAuthor ? { to: sendOptions.replyToAuthor } : {}),
          }),
        );
      }
      if (sendOptions?.attachmentUrl) {
        children.push(xml("x", { xmlns: NS.oob }, xml("url", {}, sendOptions.attachmentUrl)));
      }
      if (type === "chat") {
        children.push(xml("request", { xmlns: NS.receipts }));
      }
      await entity.send(xml("message", { to, type, id }, ...children));
      return id;
    },
    async sendChatState(to, type, state) {
      if (!client.isReady()) {
        return;
      }
      await entity.send(
        xml("message", { to, type }, xml(state, { xmlns: NS.chatStates }), xml("no-store", { xmlns: NS.noStore })),
      );
    },
    async requestUploadSlot(file) {
      if (!client.isReady()) {
        throw new Error("XMPP connection is not online");
      }
      const service = await findUploadService();
      if (!service) {
        throw new Error("The XMPP server has no file upload service (XEP-0363).");
      }
      if (service.maxFileSize !== undefined && file.size > service.maxFileSize) {
        throw new Error(`The file is larger than the server allows (${service.maxFileSize} bytes).`);
      }
      const reply = await entity.iqCaller.request(
        xml(
          "iq",
          { type: "get", to: service.jid },
          xml("request", {
            xmlns: NS.httpUpload,
            filename: file.fileName,
            size: String(file.size),
            ...(file.contentType ? { "content-type": file.contentType } : {}),
          }),
        ),
        20_000,
      );
      const slot = reply.getChild("slot", NS.httpUpload);
      const put = slot?.getChild("put");
      const putUrl = String(put?.attrs.url ?? "");
      const getUrl = String(slot?.getChild("get")?.attrs.url ?? "");
      if (!putUrl || !getUrl) {
        throw new Error("The XMPP upload service returned an incomplete answer.");
      }
      const headers: Record<string, string> = {};
      for (const header of put?.getChildren("header") ?? []) {
        const name = String(header.attrs.name ?? "");
        // XEP-0363 allows exactly these three; anything else is ignored.
        const allowed = UPLOAD_HEADERS.find((candidate) => candidate.toLowerCase() === name.toLowerCase());
        const value = header.getText().replace(/[\r\n]/g, "");
        if (allowed && value) {
          headers[allowed] = value;
        }
      }
      return { putUrl, getUrl, headers };
    },
    async joinRoom(room) {
      const roomJid = room.toLowerCase();
      if (joinedRooms.has(roomJid)) {
        return;
      }
      if (!client.isReady()) {
        throw new Error("XMPP connection is not online");
      }
      const existing = pendingJoins.get(roomJid);
      const joined =
        existing !== undefined
          ? new Promise<void>((resolve, reject) => {
              const previous = existing;
              pendingJoins.set(roomJid, {
                resolve: () => {
                  previous.resolve();
                  resolve();
                },
                reject: (error) => {
                  previous.reject(error);
                  reject(error);
                },
              });
            })
          : new Promise<void>((resolve, reject) => {
              pendingJoins.set(roomJid, { resolve, reject });
            });
      if (existing === undefined) {
        // Ask for no history: only messages sent while the bot is present should wake it.
        await entity.send(
          xml(
            "presence",
            { to: `${roomJid}/${options.nick}` },
            xml("x", { xmlns: NS.muc }, xml("history", { maxstanzas: "0" })),
          ),
        );
      }
      const timeoutMs = options.connectTimeoutMs ?? 15_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          joined,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              pendingJoins.delete(roomJid);
              reject(new Error(`timed out joining ${roomJid}`));
            }, timeoutMs);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    isInRoom: (room) => joinedRooms.has(room.toLowerCase()),
    async quit() {
      if (stopped) {
        return;
      }
      stopped = true;
      online = false;
      clearInterval(pingTimerRef.current);
      options.abortSignal?.removeEventListener("abort", onAbort);
      try {
        if (entity.status === "online") {
          await entity.send(xml("presence", { type: "unavailable" }));
        }
      } catch {
        // Best effort: the stream is closing anyway.
      }
      await entity.stop().catch(() => undefined);
    },
  };

  for (const room of options.rooms ?? []) {
    try {
      await client.joinRoom(room);
    } catch (error) {
      options.onRoomJoinError?.(room, errorFrom(error));
    }
  }

  return client;
}
