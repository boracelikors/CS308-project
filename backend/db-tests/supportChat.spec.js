// SCRUM-80: live support chat against MySQL with the real app, real sign-in and real
// WebSockets (acceptance tests 1-8, 11 and 12 of docs/sprint-4-support-chat-plan.md).
// All names and messages are fictional.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { WebSocket } = require("ws");
const { db, config, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER, DEV_SUPPORT_AGENT, DEV_SUPPORT_AGENT_2 } = require("../db/seeds/02_dev_accounts");

const ORIGIN = config.frontendOrigin.split(",")[0].trim();
let api;
let ece;
let mert;
let agent;
let agent2;
let pm;
const sockets = [];
let idCounter = 0;
const clientId = () => `t${Date.now().toString(36)}${(idCounter += 1)}`;

async function login(account) {
  const res = await api.request("POST", "/auth/login", { body: { email: account.email, password: account.password } });
  assert.equal(res.status, 200, `login ${account.email}`);
  return { id: res.body.user.id, cookie: res.cookie };
}

// Opens a socket like a browser on our frontend would. Resolves once the server says "ready".
function connect({ cookie, origin = ORIGIN } = {}) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${api.port}/support/ws`, {
      headers: { Origin: origin, ...(cookie ? { Cookie: cookie } : {}) },
    });
    const events = [];
    const waiters = [];
    ws.on("unexpected-response", (req, res) => reject(Object.assign(new Error("refused"), { status: res.statusCode })));
    ws.on("error", reject);
    ws.on("message", (data) => {
      const event = JSON.parse(data.toString());
      events.push(event);
      for (const w of [...waiters]) {
        if (w.match(event)) {
          waiters.splice(waiters.indexOf(w), 1);
          w.done(event);
        }
      }
    });
    const client = {
      ws,
      events,
      send: (event) => ws.send(JSON.stringify(event)),
      next(match, timeoutMs = 3000) {
        const seen = events.find(match);
        if (seen) return Promise.resolve(seen);
        return new Promise((ok, fail) => {
          const timer = setTimeout(() => fail(new Error("Timed out waiting for an event")), timeoutMs);
          waiters.push({ match, done: (e) => (clearTimeout(timer), ok(e)) });
        });
      },
      // Waits for the next matching event that arrives after this call
      fresh(match, timeoutMs = 3000) {
        const from = events.length;
        return client.next((e) => events.indexOf(e) >= from && match(e), timeoutMs);
      },
      close: () => ws.close(),
    };
    sockets.push(client);
    ws.on("open", () => client.next((e) => e.type === "ready").then(() => resolve(client), reject));
  });
}

const open = (cookie, body = {}) => api.request("POST", "/support/conversations", { cookie, body });
const send = (cookie, id, body, clientMessageId = clientId()) =>
  api.request("POST", `/support/conversations/${id}/messages`, { cookie, body: { body, clientMessageId } });
const claim = (cookie, id) => api.request("POST", `/support/conversations/${id}/claim`, { cookie });
const closeConv = (cookie, id) => api.request("POST", `/support/conversations/${id}/close`, { cookie });
const history = (cookie, id, after) =>
  api.request("GET", `/support/conversations/${id}/messages${after ? `?after=${after}` : ""}`, { cookie });

// Each test starts from no open conversations
async function closeEverything() {
  await db("support_conversations")
    .whereIn("status", ["waiting", "active"])
    .update({ status: "closed", open_owner_key: null, closed_at: db.fn.now() });
}

before(async () => {
  await resetTestDatabase();
  api = await startTestApp();
  ece = await registerCustomer(api, "ece.support@example.com");
  mert = await registerCustomer(api, "mert.support@example.com");
  agent = await login(DEV_SUPPORT_AGENT);
  agent2 = await login(DEV_SUPPORT_AGENT_2);
  pm = await login(DEV_PRODUCT_MANAGER);
});

after(async () => {
  for (const s of sockets) s.ws.terminate();
  await api.close();
});

test("1. a signed-in customer opens a conversation and every agent sees it in the queue", async () => {
  await closeEverything();
  const agentSocket = await connect({ cookie: agent.cookie });
  const agent2Socket = await connect({ cookie: agent2.cookie });
  const waitA = agentSocket.fresh((e) => e.type === "queue.updated" && e.waiting.length > 0);
  const waitB = agent2Socket.fresh((e) => e.type === "queue.updated" && e.waiting.length > 0);

  const res = await open(ece.cookie);
  assert.equal(res.status, 201);
  assert.equal(res.body.conversation.status, "waiting");
  assert.equal(res.body.conversation.customerName, "Test Customer");
  assert.equal(res.headers.get("cache-control"), "no-store");

  for (const event of [await waitA, await waitB]) {
    assert.deepEqual(event.waiting.map((w) => w.id), [res.body.conversation.id]);
  }
  const queue = await api.request("GET", "/support/queue", { cookie: agent.cookie });
  assert.equal(queue.status, 200);
  assert.equal(queue.body.waiting[0].id, res.body.conversation.id);
  assert.equal(queue.body.waiting[0].customerType, "customer");
  agentSocket.close();
  agent2Socket.close();
});

test("opening twice (even at the same moment) gives the same single conversation", async () => {
  await closeEverything();
  const [a, b] = await Promise.all([open(ece.cookie), open(ece.cookie)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 201]);
  assert.equal(a.body.conversation.id, b.body.conversation.id);
  const again = await open(ece.cookie);
  assert.equal(again.status, 200);
  assert.equal(again.body.conversation.id, a.body.conversation.id);
  const [{ n }] = await db("support_conversations").where({ customer_id: ece.id }).whereNot("status", "closed").count({ n: "*" });
  assert.equal(Number(n), 1);
});

test("2. a guest gets an HttpOnly cookie and comes back to the same conversation after a reload", async () => {
  await closeEverything();
  const first = await open(undefined, { displayName: "  Deniz (fictional) " });
  assert.equal(first.status, 201);
  const setCookie = first.headers.get("set-cookie");
  assert.match(setCookie, /^dobby\.support=[0-9a-f]{64};/);
  assert.match(setCookie, /HttpOnly/i);
  assert.match(setCookie, /Path=\/support/);
  assert.equal(first.body.conversation.customerName, "Deniz (fictional)");
  assert.equal(first.body.conversation.customerType, "guest");

  const guestCookie = first.cookie;
  const current = await api.request("GET", "/support/conversations/current", { cookie: guestCookie });
  assert.equal(current.body.conversation.id, first.body.conversation.id);

  // The guest socket starts with its conversation (this is what a reload does)
  const socket = await connect({ cookie: guestCookie });
  const ready = socket.events.find((e) => e.type === "ready");
  assert.equal(ready.role, "guest");
  assert.equal(ready.conversation.id, first.body.conversation.id);

  // Only the hash of the token is stored
  const token = guestCookie.split("=")[1];
  const row = await db("support_conversations").where({ id: first.body.conversation.id }).first();
  assert.notEqual(row.guest_token_hash, token);
  assert.match(row.guest_token_hash, /^[0-9a-f]{64}$/);

  // A different browser without the cookie is a different guest
  const stranger = await open(undefined, {});
  assert.notEqual(stranger.body.conversation.id, first.body.conversation.id);
  socket.close();
});

test("3. sending before an agent joins is refused with NOT_ACTIVE", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const res = await send(ece.cookie, body.conversation.id, "Hello?");
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "NOT_ACTIVE");

  const socket = await connect({ cookie: ece.cookie });
  socket.send({ type: "message.send", conversationId: body.conversation.id, clientMessageId: clientId(), body: "Hello?" });
  const error = await socket.next((e) => e.type === "error");
  assert.equal(error.code, "NOT_ACTIVE");
  const [{ n }] = await db("support_messages").where({ conversation_id: body.conversation.id }).count({ n: "*" });
  assert.equal(Number(n), 0);
  socket.close();
});

test("4. two agents claiming at the same moment: exactly one wins", async () => {
  for (let round = 0; round < 5; round += 1) {
    await closeEverything();
    const { body } = await open(ece.cookie);
    const id = body.conversation.id;
    const results = await Promise.all([claim(agent.cookie, id), claim(agent2.cookie, id)]);
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409], `round ${round}`);
    const loser = results.find((r) => r.status === 409);
    assert.equal(loser.body.error.code, "ALREADY_CLAIMED");
    const winner = results.find((r) => r.status === 200);
    const row = await db("support_conversations").where({ id }).first();
    assert.equal(row.status, "active");
    assert.equal(row.agent_id, winner.body.conversation.agentId);
  }
});

test("simultaneous claims over sockets also give one winner, and the queue empties", async () => {
  await closeEverything();
  const a = await connect({ cookie: agent.cookie });
  const b = await connect({ cookie: agent2.cookie });
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  await a.next((e) => e.type === "queue.updated" && e.waiting.some((w) => w.id === id));
  await b.next((e) => e.type === "queue.updated" && e.waiting.some((w) => w.id === id));

  const emptyA = a.fresh((e) => e.type === "queue.updated" && e.waiting.length === 0);
  a.send({ type: "conversation.claim", conversationId: id });
  b.send({ type: "conversation.claim", conversationId: id });
  const outcome = (s) =>
    s.fresh((e) => (e.type === "conversation.claimed" && e.conversationId === id) || (e.type === "error" && e.code === "ALREADY_CLAIMED"));
  const [ra, rb] = await Promise.all([outcome(a), outcome(b)]);
  const types = [ra.type, rb.type].sort();
  assert.deepEqual(types, ["conversation.claimed", "error"]);
  await emptyA;
  a.close();
  b.close();
});

test("the customer is told which agent joined", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const customerSocket = await connect({ cookie: ece.cookie });
  const joined = customerSocket.fresh((e) => e.type === "conversation.claimed");
  await claim(agent.cookie, body.conversation.id);
  const event = await joined;
  assert.equal(event.agentName, DEV_SUPPORT_AGENT.name);
  customerSocket.close();
});

test("5. customer and agent exchange messages live, in the same order, and history matches after a reconnect", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  await claim(agent.cookie, id);
  const customerSocket = await connect({ cookie: ece.cookie });
  const agentSocket = await connect({ cookie: agent.cookie });

  const script = [
    [customerSocket, "My headphones arrived without the cable."],
    [agentSocket, "Sorry about that! Which order is it?"],
    [customerSocket, "It is a test order."],
    [agentSocket, "Thanks, a replacement is on its way."],
  ];
  for (const [socket, text] of script) {
    const seenByCustomer = customerSocket.fresh((e) => e.type === "message.new" && e.message.body === text);
    const seenByAgent = agentSocket.fresh((e) => e.type === "message.new" && e.message.body === text);
    socket.send({ type: "message.send", conversationId: id, clientMessageId: clientId(), body: text });
    await Promise.all([seenByCustomer, seenByAgent]);
  }
  const ids = (s) => s.events.filter((e) => e.type === "message.new").map((e) => e.message.id);
  assert.deepEqual(ids(customerSocket), ids(agentSocket));
  const live = customerSocket.events.filter((e) => e.type === "message.new").map((e) => [e.message.from, e.message.body]);
  assert.deepEqual(live, script.map(([s, text]) => [s === customerSocket ? "customer" : "agent", text]));

  // Reconnect: history over HTTP is the same list, for both people
  customerSocket.close();
  const h1 = await history(ece.cookie, id);
  const h2 = await history(agent.cookie, id);
  assert.equal(h1.status, 200);
  assert.deepEqual(h1.body.messages.map((m) => m.id), ids(agentSocket));
  assert.deepEqual(h2.body.messages, h1.body.messages);
  assert.equal(h1.body.messages[1].senderName, DEV_SUPPORT_AGENT.name);
  // ?after= returns only what was missed
  const missed = await history(ece.cookie, id, h1.body.messages[1].id);
  assert.deepEqual(missed.body.messages.map((m) => m.body), [script[2][1], script[3][1]]);
  agentSocket.close();
});

test("quick messages from one socket are stored in the order they were sent", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  await claim(agent.cookie, id);
  const socket = await connect({ cookie: ece.cookie });
  const texts = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`);
  const last = socket.fresh((e) => e.type === "message.new" && e.message.body === "line 12", 5000);
  for (const text of texts) socket.send({ type: "message.send", conversationId: id, clientMessageId: clientId(), body: text });
  await last;
  const stored = await db("support_messages").where({ conversation_id: id }).orderBy("id").pluck("body");
  assert.deepEqual(stored, texts);
  socket.close();
});

test("6. the same clientMessageId sent three times (even at once) is stored once", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  await claim(agent.cookie, id);
  const cid = clientId();
  const results = await Promise.all([1, 2, 3].map(() => send(ece.cookie, id, "Only once please", cid)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set(results.map((r) => r.body.message.id)).size, 1);
  assert.equal(results.filter((r) => r.body.duplicate).length, 2);

  // Over the socket a resend comes back with the same id
  const socket = await connect({ cookie: ece.cookie });
  socket.send({ type: "message.send", conversationId: id, clientMessageId: cid, body: "Only once please" });
  const echoed = await socket.fresh((e) => e.type === "message.new");
  assert.equal(echoed.message.id, results[0].body.message.id);
  const [{ n }] = await db("support_messages").where({ conversation_id: id }).count({ n: "*" });
  assert.equal(Number(n), 1);
  socket.close();
});

test("7. nobody else can read or write the conversation", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  await claim(agent.cookie, id);
  await send(ece.cookie, id, "Private question");
  const guest = await open(undefined, {});

  for (const [who, cookie] of [["another customer", mert.cookie], ["another agent", agent2.cookie], ["a guest", guest.cookie]]) {
    const read = await history(cookie, id);
    assert.equal(read.status, 404, `${who} read`);
    assert.equal(read.body.error.code, "CONVERSATION_NOT_FOUND");
    const write = await send(cookie, id, "let me in");
    assert.equal(write.status, 404, `${who} write`);
    const shut = await closeConv(cookie, id);
    assert.equal(shut.status, 404, `${who} close`);
  }
  // Someone else's conversation and a missing one look the same
  const missing = await history(mert.cookie, 999999);
  assert.deepEqual(missing.body, (await history(mert.cookie, id)).body);

  assert.equal((await history(pm.cookie, id)).status, 404, "product manager read");
  assert.equal((await history(undefined, id)).status, 401, "nobody");
  assert.equal((await api.request("GET", "/support/queue", { cookie: ece.cookie })).status, 403);
  assert.equal((await api.request("GET", "/support/queue", { cookie: pm.cookie })).status, 403);
  assert.equal((await api.request("GET", "/support/queue", {})).status, 401);
  assert.equal((await claim(ece.cookie, id)).status, 403);
  assert.equal((await open(pm.cookie)).status, 403, "staff cannot open a customer chat");
  assert.equal((await open(agent.cookie)).status, 403, "agents cannot open a customer chat");

  // A socket of another customer never receives this conversation's messages
  const spy = await connect({ cookie: mert.cookie });
  await send(ece.cookie, id, "Still private");
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(spy.events.some((e) => e.type === "message.new"), false);
  spy.close();
});

test("8. sockets from another website or without a valid identity are refused", async () => {
  await assert.rejects(connect({ cookie: ece.cookie, origin: "http://evil.example" }), (err) => err.status === 403);
  await assert.rejects(connect({ cookie: undefined }), (err) => err.status === 401);
  await assert.rejects(connect({ cookie: "dobby.sid=s%3Aforged.signature" }), (err) => err.status === 401);
  await assert.rejects(connect({ cookie: pm.cookie }), (err) => err.status === 403);
  await assert.rejects(connect({ cookie: "dobby.support=not-a-real-token" }), (err) => err.status === 401);
});

test("after logging out, the open socket stops working at the next event", async () => {
  const temp = await registerCustomer(api, "temp.support@example.com");
  const socket = await connect({ cookie: temp.cookie });
  const closed = new Promise((resolve) => socket.ws.on("close", (code) => resolve(code)));
  await api.request("POST", "/auth/logout", { cookie: temp.cookie });
  socket.send({ type: "ping" });
  assert.equal(await closed, 4401);
});

test("11. after closing, sending is refused, the conversation leaves the queue and a new chat can start", async () => {
  await closeEverything();
  // Closing a waiting conversation takes it out of the queue
  const waiting = await open(ece.cookie);
  assert.equal((await closeConv(ece.cookie, waiting.body.conversation.id)).body.conversation.status, "closed");
  const queue = await api.request("GET", "/support/queue", { cookie: agent.cookie });
  assert.equal(queue.body.waiting.some((w) => w.id === waiting.body.conversation.id), false);

  // Closing an active one, by the agent, tells the customer
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  assert.notEqual(id, waiting.body.conversation.id);
  await claim(agent.cookie, id);
  const customerSocket = await connect({ cookie: ece.cookie });
  const closedEvent = customerSocket.fresh((e) => e.type === "conversation.closed");
  const res = await closeConv(agent.cookie, id);
  assert.equal(res.status, 200);
  assert.equal((await closedEvent).conversationId, id);

  const late = await send(ece.cookie, id, "One more thing");
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, "CONVERSATION_CLOSED");
  // Closing twice is harmless; history stays readable
  assert.equal((await closeConv(ece.cookie, id)).status, 200);
  assert.equal((await history(ece.cookie, id)).status, 200);
  const current = await api.request("GET", "/support/conversations/current", { cookie: ece.cookie });
  assert.equal(current.body.conversation, null);
  customerSocket.close();
});

test("12. messages are trimmed plain text of 1-1000 characters", async () => {
  await closeEverything();
  const { body } = await open(ece.cookie);
  const id = body.conversation.id;
  await claim(agent.cookie, id);
  for (const bad of ["", "   ", "x".repeat(1001), 42, null]) {
    const res = await send(ece.cookie, id, bad);
    assert.equal(res.status, 400, JSON.stringify(bad));
    assert.equal(res.body.error.code, "INVALID_MESSAGE");
  }
  const badId = await api.request("POST", `/support/conversations/${id}/messages`, {
    cookie: ece.cookie,
    body: { body: "hi", clientMessageId: "has spaces" },
  });
  assert.equal(badId.body.error.code, "INVALID_CLIENT_MESSAGE_ID");

  const ok = await send(ece.cookie, id, "  <b>not bold</b>  ");
  assert.equal(ok.status, 201);
  assert.equal(ok.body.message.body, "<b>not bold</b>");
  const max = await send(ece.cookie, id, "ğ".repeat(1000));
  assert.equal(max.status, 201);
});

test("agents can list the conversations they are handling (console after a reload)", async () => {
  await closeEverything();
  const { body } = await open(mert.cookie);
  await claim(agent2.cookie, body.conversation.id);
  const mine = await api.request("GET", "/support/agent/conversations", { cookie: agent2.cookie });
  assert.deepEqual(mine.body.conversations.map((c) => c.id), [body.conversation.id]);
  const theirs = await api.request("GET", "/support/agent/conversations", { cookie: agent.cookie });
  assert.equal(theirs.body.conversations.some((c) => c.id === body.conversation.id), false);
});
