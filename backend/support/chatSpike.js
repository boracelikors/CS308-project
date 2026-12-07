// SCRUM-70 spike: the smallest live support chat that works end to end, to test the
// basic WebSocket connection before Sprint 5. In memory only, no database, no real
// sign-in: who a client is comes from its "hello" message here, and from the login
// session cookie in the real feature (see docs/sprint-4-support-chat-plan.md).
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const { WebSocketServer } = require("ws");

const MAX_BODY = 1000;

// Plain text only: trimmed, 1-1000 characters
function parseBody(value) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body && [...body].length <= MAX_BODY ? body : null;
}

function startSpikeServer({ port = 0 } = {}) {
  const server = http.createServer();
  const wss = new WebSocketServer({ server, path: "/support/ws", maxPayload: 16 * 1024 });
  const conversations = new Map(); // id -> { id, status, customerName, agentName, messages }
  const clients = new Set(); // { socket, role, name, conversationId }

  const send = (client, event) => client.socket.send(JSON.stringify(event));
  const agents = () => [...clients].filter((c) => c.role === "agent");
  const inConversation = (id) => [...clients].filter((c) => c.conversationId === id);
  const queue = () =>
    [...conversations.values()]
      .filter((c) => c.status === "waiting")
      .map(({ id, customerName }) => ({ id, customerName }));
  const fail = (client, code, message) => send(client, { type: "error", code, message });

  function handle(client, event) {
    if (event.type === "hello") {
      if (!["guest", "customer", "agent"].includes(event.role)) return fail(client, "BAD_ROLE", "Unknown role.");
      client.role = event.role;
      client.name = String(event.name || "Guest").slice(0, 60);
      if (client.role === "agent") return send(client, { type: "queue.updated", waiting: queue() });
      // A customer or guest opens a waiting conversation
      const conversation = { id: randomUUID(), status: "waiting", customerName: client.name, agentName: null, messages: [] };
      conversations.set(conversation.id, conversation);
      client.conversationId = conversation.id;
      send(client, { type: "conversation.opened", conversationId: conversation.id, status: "waiting" });
      for (const agent of agents()) send(agent, { type: "queue.updated", waiting: queue() });
      return undefined;
    }
    if (!client.role) return fail(client, "HELLO_FIRST", "Say hello first.");

    const conversation = conversations.get(event.conversationId);
    if (!conversation) return fail(client, "CONVERSATION_NOT_FOUND", "No such conversation.");

    if (event.type === "conversation.claim") {
      if (client.role !== "agent") return fail(client, "FORBIDDEN", "Only support agents can claim.");
      // Check and set in one step: two agents claiming at once cannot both win
      if (conversation.status !== "waiting") return fail(client, "ALREADY_CLAIMED", "Another agent took this conversation.");
      conversation.status = "active";
      conversation.agentName = client.name;
      client.conversationId = conversation.id;
      for (const c of inConversation(conversation.id)) {
        send(c, { type: "conversation.claimed", conversationId: conversation.id, agentName: client.name });
      }
      for (const agent of agents()) send(agent, { type: "queue.updated", waiting: queue() });
      return undefined;
    }

    // Only the two people in the conversation may write to it
    if (client.conversationId !== conversation.id) return fail(client, "FORBIDDEN", "Not your conversation.");

    if (event.type === "message.send") {
      if (conversation.status !== "active") return fail(client, "NOT_ACTIVE", "No agent has joined yet.");
      const body = parseBody(event.body);
      if (body === null) return fail(client, "INVALID_MESSAGE", "Messages are 1-1000 characters of text.");
      // A resend with the same clientMessageId is delivered once
      const existing = conversation.messages.find((m) => m.clientMessageId === event.clientMessageId && m.from === client.role);
      const message = existing ?? {
        id: conversation.messages.length + 1,
        conversationId: conversation.id,
        clientMessageId: event.clientMessageId,
        from: client.role,
        senderName: client.name,
        body,
        sentAt: new Date().toISOString(),
      };
      if (!existing) conversation.messages.push(message);
      for (const c of inConversation(conversation.id)) send(c, { type: "message.new", message });
      return undefined;
    }

    if (event.type === "conversation.close") {
      conversation.status = "closed";
      for (const c of inConversation(conversation.id)) send(c, { type: "conversation.closed", conversationId: conversation.id });
      return undefined;
    }
    return fail(client, "UNKNOWN_EVENT", "Unknown event type.");
  }

  wss.on("connection", (socket) => {
    const client = { socket, role: null, name: null, conversationId: null };
    clients.add(client);
    socket.on("message", (data) => {
      let event;
      try {
        event = JSON.parse(data.toString());
      } catch {
        return fail(client, "INVALID_JSON", "Messages must be JSON.");
      }
      return handle(client, event ?? {});
    });
    socket.on("close", () => clients.delete(client));
  });

  return new Promise((resolve) => {
    server.listen(port, "127.0.0.1", () => {
      const url = `ws://127.0.0.1:${server.address().port}/support/ws`;
      resolve({
        url,
        conversations,
        close: () =>
          new Promise((done) => {
            for (const c of clients) c.socket.terminate();
            wss.close(() => server.close(done));
          }),
      });
    });
  });
}

// A test client: collects every event and lets the caller wait for a specific one
function connectClient(url) {
  return new Promise((resolve, reject) => {
    const socket = new (require("ws").WebSocket)(url);
    const events = [];
    const waiters = [];
    socket.on("message", (data) => {
      const event = JSON.parse(data.toString());
      events.push(event);
      for (const w of [...waiters]) {
        if (w.match(event)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.resolve(event);
        }
      }
    });
    socket.on("error", reject);
    socket.on("open", () =>
      resolve({
        events,
        send: (event) => socket.send(JSON.stringify(event)),
        // Resolves with the first already-received or future event that matches
        next: (match, timeoutMs = 2000) =>
          new Promise((ok, fail) => {
            const seen = events.find(match);
            if (seen) return ok(seen);
            const timer = setTimeout(() => fail(new Error("Timed out waiting for an event")), timeoutMs);
            waiters.push({ match, resolve: (e) => (clearTimeout(timer), ok(e)) });
            return undefined;
          }),
        close: () => socket.close(),
      })
    );
  });
}

module.exports = { startSpikeServer, connectClient, parseBody };
