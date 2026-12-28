// SCRUM-80: the live part of support chat, a WebSocket at /support/ws on the same HTTP
// server as the API (the Sprint 4 spike, now connected to real sign-in and MySQL).
//
// Who is connecting is decided once, during the upgrade, from the login session cookie
// (customers and support agents) or the guest cookie. A message can never change it.
// A connection is refused when the Origin is not our frontend (so another website cannot
// open a socket with the visitor's cookie) or when there is no customer, guest or agent.
//
// Client -> server: { type: "conversation.open", displayName? }
//                   { type: "conversation.claim", conversationId }
//                   { type: "message.send", conversationId, clientMessageId, body }
//                   { type: "conversation.close", conversationId }
//                   { type: "ping" }
// Server -> client: ready, queue.updated, conversation.opened, conversation.claimed,
//                   message.new, conversation.closed, pong, error { code, message }
const { WebSocketServer, WebSocket } = require("ws");
const { SupportError, actorFrom, parseId } = require("./supportRules");
const { readGuestTokenHash } = require("./guestCookie");

const SOCKET_PATH = "/support/ws";
const MAX_EVENT_BYTES = 16 * 1024;
const RATE_LIMIT = { events: 20, windowMs: 10_000 }; // per connection
const HEARTBEAT_MS = 30_000;

// Pure helpers, exported for unit tests
function isAllowedOrigin(origin, allowedOrigins) {
  return typeof origin === "string" && allowedOrigins.includes(origin);
}

function pathOf(url) {
  try {
    return new URL(url, "http://localhost").pathname;
  } catch {
    return null;
  }
}

// Sliding window: true while the connection stays under the limit
function createRateLimiter({ events, windowMs }, now = () => Date.now()) {
  const times = [];
  return () => {
    const t = now();
    while (times.length && t - times[0] >= windowMs) times.shift();
    if (times.length >= events) return false;
    times.push(t);
    return true;
  };
}

function reject(socket, status, text) {
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

function attachSupportSocket({ server, sessionMiddleware, service, allowedOrigins, heartbeatMs = HEARTBEAT_MS }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_EVENT_BYTES });

  function onUpgrade(req, socket, head) {
    if (pathOf(req.url) !== SOCKET_PATH) return reject(socket, 404, "Not Found");
    if (!isAllowedOrigin(req.headers.origin, allowedOrigins)) return reject(socket, 403, "Forbidden");
    // Reuse the normal login session middleware to read the session behind the cookie
    sessionMiddleware(req, {}, () => {
      const actor = actorFrom(req.session?.user, readGuestTokenHash(req.headers.cookie));
      if (!actor) return reject(socket, 401, "Unauthorized");
      if (actor.kind === "staff") return reject(socket, 403, "Forbidden");
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req, actor));
      return undefined;
    });
    return undefined;
  }
  server.on("upgrade", onUpgrade);

  // A signed-in person who logged out (session deleted) loses the socket at the next event
  function sessionStillValid(req, actor) {
    if (actor.kind === "guest") return Promise.resolve(true);
    return new Promise((resolve) => {
      if (!req.sessionStore || !req.sessionID) return resolve(false);
      req.sessionStore.get(req.sessionID, (err, session) => resolve(!err && Boolean(session?.user)));
      return undefined;
    });
  }

  wss.on("connection", (ws, req, actor) => {
    const send = (event) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
    };
    const client = { actor, send };
    const remove = service.hub.add(client);
    const allow = createRateLimiter(RATE_LIMIT);
    ws.isAlive = true;
    ws.on("pong", () => {
      ws.isAlive = true;
    });

    const fail = (code, message, extra = {}) => send({ type: "error", code, message, ...extra });

    async function dispatch(event) {
      const conversationId = parseId(event.conversationId);
      switch (event.type) {
        case "ping":
          return send({ type: "pong" });
        case "conversation.open": {
          const { conversation } = await service.open(actor, { displayName: event.displayName });
          return send({ type: "conversation.opened", conversationId: conversation.id, status: conversation.status, conversation });
        }
        case "conversation.claim":
          // The claimed event reaches this agent through the hub (they are now a participant)
          await service.claim(actor, conversationId);
          return undefined;
        case "message.send": {
          const { message, duplicate } = await service.send(actor, conversationId, {
            body: event.body,
            clientMessageId: event.clientMessageId,
          });
          // A resend is not broadcast again, but the sender gets the stored message (same id) back
          if (duplicate) send({ type: "message.new", message });
          return undefined;
        }
        case "conversation.close":
          await service.close(actor, conversationId);
          return undefined;
        default:
          return fail("UNKNOWN_EVENT", "Unknown event type.");
      }
    }

    async function onEvent(data) {
      if (!allow()) return fail("RATE_LIMITED", "Too many messages. Please slow down.");
      let event;
      try {
        event = JSON.parse(data.toString());
      } catch {
        return fail("INVALID_JSON", "Events must be JSON.");
      }
      if (!event || typeof event !== "object") return fail("INVALID_JSON", "Events must be JSON objects.");
      if (!(await sessionStillValid(req, actor))) {
        fail("UNAUTHENTICATED", "Your session has ended. Please log in again.");
        return ws.close(4401, "Session ended");
      }
      try {
        await dispatch(event);
      } catch (err) {
        if (err instanceof SupportError) {
          return fail(err.code, err.message, { requestType: event.type, conversationId: event.conversationId ?? null });
        }
        console.error(`Support socket event ${event.type} failed:`, err);
        return fail("INTERNAL_ERROR", "Something went wrong. Please try again.");
      }
      return undefined;
    }

    // Events from one connection are handled one at a time, in the order they arrived,
    // so two quick messages are stored (and numbered) in the order they were typed
    let queue = Promise.resolve();
    ws.on("message", (data) => {
      queue = queue.then(() => onEvent(data)).catch((err) => console.error("Support socket event failed:", err));
    });

    ws.on("close", remove);
    ws.on("error", () => ws.terminate());

    // First state after connecting or reconnecting
    (async () => {
      try {
        if (actor.kind === "agent") {
          send({ type: "ready", role: "agent", conversations: await service.agentConversations(actor) });
          send({ type: "queue.updated", waiting: await service.queue(actor) });
        } else {
          const current = await service.current(actor);
          send({ type: "ready", role: actor.kind, conversation: current?.conversation ?? null, messages: current?.messages ?? [] });
        }
      } catch (err) {
        console.error("Support socket start failed:", err);
        fail("INTERNAL_ERROR", "Something went wrong. Please reconnect.");
      }
    })();
  });

  // Drop connections that stopped answering pings (closed laptops, lost Wi-Fi)
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, heartbeatMs);
  heartbeat.unref();

  return {
    wss,
    close() {
      clearInterval(heartbeat);
      server.off("upgrade", onUpgrade);
      for (const ws of wss.clients) ws.terminate();
      return new Promise((resolve) => wss.close(() => resolve()));
    },
  };
}

module.exports = { SOCKET_PATH, attachSupportSocket, isAllowedOrigin, pathOf, createRateLimiter };
