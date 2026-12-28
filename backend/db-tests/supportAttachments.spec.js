// SCRUM-81: chat files and customer context against MySQL with the real app and sign-in
// (acceptance tests 9 and 10 of docs/sprint-4-support-chat-plan.md). Fictional data only.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { randomUUID } = require("node:crypto");
const { WebSocket } = require("ws");
const { db, config, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER, DEV_SUPPORT_AGENT, DEV_SUPPORT_AGENT_2 } = require("../db/seeds/02_dev_accounts");

const ORIGIN = config.frontendOrigin.split(",")[0].trim();
const CARD = { cardholderName: "Context Tester", cardNumber: "4242 4242 4242 4242", expiryMonth: 12, expiryYear: 2099, cvc: "123" };
const MB = 1024 * 1024;

// Small but real file headers (the server only looks at the first bytes)
const FILES = {
  pdf: Buffer.concat([Buffer.from("%PDF-1.4\n% fictional test document\n"), Buffer.alloc(2000, 32)]),
  png: Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(500, 1)]),
  mp4: Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(4000, 2)]),
  exe: Buffer.concat([Buffer.from("MZ\x90\x00"), Buffer.alloc(500, 3)]),
};

let api;
let ece;
let mert;
let agent;
let agent2;
let pm;
let conversationId;
const sockets = [];
const cid = () => randomUUID();

async function login(account) {
  const res = await api.request("POST", "/auth/login", { body: { email: account.email, password: account.password } });
  assert.equal(res.status, 200);
  return { id: res.body.user.id, cookie: res.cookie };
}

// Raw upload, as the chat widget sends it: the file is the whole body
async function upload(cookie, id, buffer, { fileName = "file.pdf", contentType = "application/pdf", clientMessageId = cid(), caption } = {}) {
  const params = new URLSearchParams({ fileName, clientMessageId, ...(caption ? { caption } : {}) });
  const res = await fetch(`${api.base}/support/conversations/${id}/attachments?${params}`, {
    method: "POST",
    headers: { "Content-Type": contentType, ...(cookie ? { Cookie: cookie } : {}) },
    body: buffer,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function download(cookie, url, headers = {}) {
  const res = await fetch(api.base + url, { headers: { ...(cookie ? { Cookie: cookie } : {}), ...headers } });
  return { status: res.status, headers: res.headers, body: Buffer.from(await res.arrayBuffer()) };
}

function connect(cookie) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${api.port}/support/ws`, { headers: { Origin: ORIGIN, Cookie: cookie } });
    const events = [];
    ws.on("message", (d) => events.push(JSON.parse(d.toString())));
    ws.on("error", reject);
    sockets.push(ws);
    ws.on("open", () => resolve({ ws, events }));
  });
}

const waitFor = async (check, timeoutMs = 3000) => {
  const start = Date.now();
  for (;;) {
    const found = check();
    if (found) return found;
    if (Date.now() - start > timeoutMs) throw new Error("Timed out");
    await new Promise((r) => setTimeout(r, 20));
  }
};

async function newActiveConversation(customer, byAgent = agent) {
  await db("support_conversations")
    .whereIn("status", ["waiting", "active"])
    .update({ status: "closed", open_owner_key: null, closed_at: db.fn.now() });
  const opened = await api.request("POST", "/support/conversations", { cookie: customer.cookie, body: {} });
  const id = opened.body.conversation.id;
  const claimed = await api.request("POST", `/support/conversations/${id}/claim`, { cookie: byAgent.cookie });
  assert.equal(claimed.status, 200);
  return id;
}

before(async () => {
  fs.rmSync(config.supportUploadDir, { recursive: true, force: true });
  await resetTestDatabase();
  api = await startTestApp();
  ece = await registerCustomer(api, "ece.files@example.com");
  mert = await registerCustomer(api, "mert.files@example.com");
  agent = await login(DEV_SUPPORT_AGENT);
  agent2 = await login(DEV_SUPPORT_AGENT_2);
  pm = await login(DEV_PRODUCT_MANAGER);

  // Ece has an order on its way, something in her cart and a saved product
  await api.request("POST", "/cart/items", { cookie: ece.cookie, body: { productId: 11, quantity: 1 } });
  const cart = await api.request("GET", "/cart", { cookie: ece.cookie });
  const order = await api.request("POST", "/checkout", {
    cookie: ece.cookie,
    body: { requestKey: cid(), expectedTotal: cart.body.cart?.subtotal ?? cart.body.subtotal, payment: CARD },
  });
  assert.equal(order.status, 201, JSON.stringify(order.body));
  const orderId = order.body.order.id;
  const moved = await api.request("PATCH", `/orders/${orderId}/status`, { cookie: pm.cookie, body: { status: "in_transit" } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  await api.request("POST", "/cart/items", { cookie: ece.cookie, body: { productId: 9, quantity: 2 } });
  await api.request("PUT", "/wishlist/items/7", { cookie: ece.cookie });

  conversationId = await newActiveConversation(ece);
});

after(async () => {
  for (const ws of sockets) ws.terminate();
  await api.close();
  fs.rmSync(config.supportUploadDir, { recursive: true, force: true });
});

test("9. the claiming agent sees the customer's profile, cart, orders with delivery status and wishlist", async () => {
  const res = await api.request("GET", `/support/conversations/${conversationId}/context`, { cookie: agent.cookie });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const { customer } = res.body;
  assert.equal(res.body.customerType, "customer");
  assert.deepEqual(Object.keys(customer).sort(), ["cart", "orders", "profile", "wishlist"]);
  assert.equal(customer.profile.email, "ece.files@example.com");
  assert.equal(customer.profile.homeAddress, "Orta Mah. Universite Cad. No:27, Tuzla");
  assert.deepEqual(customer.cart.items.map((i) => [i.productId, i.quantity]), [[9, 2]]);
  assert.equal(customer.orders.length, 1);
  assert.equal(customer.orders[0].status, "in_transit");
  assert.equal(customer.orders[0].items[0].productId, 11);
  assert.deepEqual(customer.wishlist.items.map((i) => i.productId), [7]);

  // Nothing secret
  const text = JSON.stringify(res.body);
  for (const secret of ["password", "tax", "cardLast4", "4242", "paymentReference"]) {
    assert.equal(text.includes(secret), false, secret);
  }
});

test("9. nobody else can see the customer context", async () => {
  const path = `/support/conversations/${conversationId}/context`;
  assert.equal((await api.request("GET", path, { cookie: ece.cookie })).status, 403, "the customer");
  assert.equal((await api.request("GET", path, { cookie: agent2.cookie })).status, 404, "another agent");
  assert.equal((await api.request("GET", path, { cookie: mert.cookie })).status, 404, "another customer");
  assert.equal((await api.request("GET", path, { cookie: pm.cookie })).status, 404, "a product manager");
  assert.equal((await api.request("GET", path, {})).status, 401, "nobody");
});

test("a guest conversation has no customer context", async () => {
  const guest = await api.request("POST", "/support/conversations", { body: { displayName: "Deniz (fictional)" } });
  await api.request("POST", `/support/conversations/${guest.body.conversation.id}/claim`, { cookie: agent2.cookie });
  const res = await api.request("GET", `/support/conversations/${guest.body.conversation.id}/context`, { cookie: agent2.cookie });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { conversationId: guest.body.conversation.id, customerType: "guest", customer: null });
  await api.request("POST", `/support/conversations/${guest.body.conversation.id}/close`, { cookie: agent2.cookie });
});

test("10. a PDF, a PNG and an MP4 can be sent and downloaded by both participants", async () => {
  const id = await newActiveConversation(ece);
  const customerSocket = await connect(ece.cookie);
  const agentSocket = await connect(agent.cookie);
  await waitFor(() => customerSocket.events.find((e) => e.type === "ready"));
  await waitFor(() => agentSocket.events.find((e) => e.type === "ready"));

  const sent = [
    [ece, FILES.pdf, "Fatura özeti.pdf", "application/pdf", "pdf"],
    [ece, FILES.png, "broken-cable.png", "image/png", "image"],
    [agent, FILES.mp4, "how-to-connect", "video/mp4", "video"],
  ];
  for (const [who, buffer, fileName, contentType, kind] of sent) {
    const res = await upload(who.cookie, id, buffer, { fileName, contentType });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const { attachment } = res.body.message;
    assert.equal(attachment.contentType, contentType);
    assert.equal(attachment.kind, kind);
    assert.equal(attachment.sizeBytes, buffer.length);
    // Both people are told live
    for (const s of [customerSocket, agentSocket]) {
      await waitFor(() => s.events.find((e) => e.type === "message.new" && e.message.attachment?.id === attachment.id));
    }
    for (const reader of [ece, agent]) {
      const file = await download(reader.cookie, attachment.url);
      assert.equal(file.status, 200);
      assert.ok(file.body.equals(buffer), "same bytes back");
      assert.equal(file.headers.get("content-type"), contentType);
      assert.equal(file.headers.get("x-content-type-options"), "nosniff");
      assert.match(file.headers.get("content-disposition"), /^attachment;/);
      assert.match(file.headers.get("content-security-policy"), /sandbox/);
    }
  }
  // Names: Turkish letters kept, missing extension added
  const history = await api.request("GET", `/support/conversations/${id}/messages`, { cookie: ece.cookie });
  assert.deepEqual(history.body.messages.map((m) => m.attachment.fileName), ["Fatura özeti.pdf", "broken-cable.png", "how-to-connect.mp4"]);
  assert.deepEqual(history.body.messages.map((m) => m.from), ["customer", "customer", "agent"]);

  // Stored outside the public folders, under a random name without an extension
  const rows = await db("support_attachments").where({ conversation_id: id });
  for (const row of rows) {
    assert.match(row.storage_key, /^[0-9a-f-]{36}$/);
    assert.ok(fs.existsSync(`${config.supportUploadDir}/${row.storage_key}`));
  }
});

test("images and videos can be shown in the page, PDFs are always downloaded", async () => {
  const id = await newActiveConversation(ece);
  const png = await upload(ece.cookie, id, FILES.png, { fileName: "a.png", contentType: "image/png" });
  const pdf = await upload(ece.cookie, id, FILES.pdf, { fileName: "a.pdf" });
  const inlinePng = await download(ece.cookie, `${png.body.message.attachment.url}?inline=1`);
  assert.match(inlinePng.headers.get("content-disposition"), /^inline;/);
  assert.equal(inlinePng.headers.get("cross-origin-resource-policy"), "same-site");
  const inlinePdf = await download(ece.cookie, `${pdf.body.message.attachment.url}?inline=1`);
  assert.match(inlinePdf.headers.get("content-disposition"), /^attachment;/);
});

test("videos can be fetched in parts (Range), which Safari needs to play them", async () => {
  const id = await newActiveConversation(ece);
  const res = await upload(agent.cookie, id, FILES.mp4, { fileName: "clip.mp4", contentType: "video/mp4" });
  const part = await download(ece.cookie, res.body.message.attachment.url, { Range: "bytes=0-99" });
  assert.equal(part.status, 206);
  assert.equal(part.body.length, 100);
  assert.equal(part.headers.get("content-range"), `bytes 0-99/${FILES.mp4.length}`);
  assert.ok(part.body.equals(FILES.mp4.subarray(0, 100)));
});

test("10. a program renamed to .pdf and oversized files are refused, and nothing is kept", async () => {
  const id = await newActiveConversation(ece);
  const before = fs.existsSync(config.supportUploadDir) ? fs.readdirSync(config.supportUploadDir).length : 0;

  const exe = await upload(ece.cookie, id, FILES.exe, { fileName: "invoice.pdf", contentType: "application/pdf" });
  assert.equal(exe.status, 415);
  assert.equal(exe.body.error.code, "UNSUPPORTED_FILE_TYPE");

  const bigPdf = Buffer.concat([FILES.pdf, Buffer.alloc(10 * MB)]);
  const big = await upload(ece.cookie, id, bigPdf, { fileName: "big.pdf" });
  assert.equal(big.status, 413);
  assert.equal(big.body.error.code, "FILE_TOO_LARGE");

  const hugeVideo = Buffer.concat([FILES.mp4, Buffer.alloc(50 * MB)]);
  const huge = await upload(ece.cookie, id, hugeVideo, { fileName: "huge.mp4", contentType: "video/mp4" });
  assert.equal(huge.status, 413);
  assert.equal(huge.body.error.code, "FILE_TOO_LARGE");

  const empty = await upload(ece.cookie, id, Buffer.alloc(0), { fileName: "empty.pdf" });
  assert.equal(empty.status, 400);
  assert.equal(empty.body.error.code, "EMPTY_FILE");

  const after = fs.existsSync(config.supportUploadDir) ? fs.readdirSync(config.supportUploadDir).length : 0;
  assert.equal(after, before, "no refused file is left on disk");
  const [{ n }] = await db("support_messages").where({ conversation_id: id }).count({ n: "*" });
  assert.equal(Number(n), 0);
});

test("10. a third person can neither download nor upload", async () => {
  const id = await newActiveConversation(ece);
  const res = await upload(ece.cookie, id, FILES.pdf, { fileName: "private.pdf" });
  const url = res.body.message.attachment.url;
  for (const [who, cookie, status] of [
    ["another customer", mert.cookie, 404],
    ["another agent", agent2.cookie, 404],
    ["a product manager", pm.cookie, 404],
    ["nobody", undefined, 401],
  ]) {
    assert.equal((await download(cookie, url)).status, status, `${who} download`);
  }
  assert.equal((await download(ece.cookie, "/support/attachments/999999")).status, 404);
  const intruder = await upload(mert.cookie, id, FILES.pdf, { fileName: "x.pdf" });
  assert.equal(intruder.status, 404);
  assert.equal(intruder.body.error.code, "CONVERSATION_NOT_FOUND");
});

test("files cannot be sent before an agent joins or after closing", async () => {
  await db("support_conversations")
    .whereIn("status", ["waiting", "active"])
    .update({ status: "closed", open_owner_key: null, closed_at: db.fn.now() });
  const opened = await api.request("POST", "/support/conversations", { cookie: ece.cookie, body: {} });
  const id = opened.body.conversation.id;
  const early = await upload(ece.cookie, id, FILES.png, { fileName: "a.png", contentType: "image/png" });
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, "NOT_ACTIVE");
  await api.request("POST", `/support/conversations/${id}/claim`, { cookie: agent.cookie });
  await api.request("POST", `/support/conversations/${id}/close`, { cookie: ece.cookie });
  const late = await upload(ece.cookie, id, FILES.png, { fileName: "a.png", contentType: "image/png" });
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, "CONVERSATION_CLOSED");
});

test("a resent file upload (same clientMessageId) is stored once", async () => {
  const id = await newActiveConversation(ece);
  const same = cid();
  const results = await Promise.all([1, 2, 3].map(() => upload(ece.cookie, id, FILES.png, { fileName: "a.png", contentType: "image/png", clientMessageId: same })));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 200, 201]);
  assert.equal(new Set(results.map((r) => r.body.message.attachment.id)).size, 1);
  const rows = await db("support_attachments").where({ conversation_id: id });
  assert.equal(rows.length, 1);
  const onDisk = fs.readdirSync(config.supportUploadDir).filter((name) => name === rows[0].storage_key);
  assert.equal(onDisk.length, 1);
});

test("a file can come with a short caption", async () => {
  const id = await newActiveConversation(ece);
  const res = await upload(ece.cookie, id, FILES.png, { fileName: "cable.png", contentType: "image/png", caption: "  This is the cable  " });
  assert.equal(res.status, 201);
  assert.equal(res.body.message.body, "This is the cable");
  const bad = await upload(ece.cookie, id, FILES.png, { fileName: "cable.png", contentType: "image/png", caption: "x".repeat(1001) });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error.code, "INVALID_MESSAGE");
});
