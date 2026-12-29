// Selective returns end to end over HTTP with MySQL (SCRUM-83).
// Contract: docs/sprint-4-cancellations-returns.md, sections 2, 3 and 6. Run with: npm run test:db
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { db, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER, DEV_SALES_MANAGER } = require("../db/seeds/02_dev_accounts");
const { createMockBank } = require("../payment/mockBank");

const PAYMENT = { cardholderName: "Return Tester", cardNumber: "4242424242424242", expiryMonth: 12, expiryYear: 2099, cvc: "123" };

let api;
let manager;
let sales;
const sentEmails = [];
const mailControl = { fail: false };
const realBank = createMockBank();
const bank = realBank;

const stockOf = async (id) => (await db("products").where({ id }).first("quantity_in_stock")).quantity_in_stock;
const login = async (account) => (await api.request("POST", "/auth/login", { body: account })).cookie;

// Buys [productId, quantity] items for a new customer and has the product manager deliver them
async function deliveredOrder(items, { deliver = true } = {}) {
  const { cookie } = await registerCustomer(api, `returns-${randomUUID().slice(0, 8)}@example.test`);
  let subtotal;
  for (const [productId, quantity] of items) {
    const res = await api.request("POST", "/cart/items", { cookie, body: { productId, quantity } });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    subtotal = res.body.cart.subtotal;
  }
  const res = await api.request("POST", "/checkout", { cookie, body: { requestKey: randomUUID(), expectedTotal: subtotal, payment: PAYMENT } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { order } = res.body;
  if (deliver) {
    for (const status of ["in_transit", "delivered"]) {
      assert.equal((await api.request("PATCH", `/orders/${order.id}/status`, { cookie: manager, body: { status } })).status, 200);
    }
  }
  const itemOf = (productId) => order.items.find((it) => it.productId === productId);
  const orderItems = await db("order_items").where({ order_id: order.id });
  const orderItemId = (productId) => orderItems.find((it) => it.product_id === productId).id;
  return { cookie, order, itemOf, orderItemId };
}

const requestReturn = (cookie, orderId, items, { requestKey = randomUUID(), reason } = {}) =>
  api.request("POST", `/orders/${orderId}/returns`, { cookie, body: { requestKey, items, reason } });

before(async () => {
  await resetTestDatabase();
  api = await startTestApp({
    bank,
    mailer: {
      configured: true,
      async send(message) {
        if (mailControl.fail) throw Object.assign(new Error("mailbox offline"), { code: "ECONNREFUSED" });
        sentEmails.push(message);
      },
    },
  });
  manager = await login(DEV_PRODUCT_MANAGER);
  sales = await login(DEV_SALES_MANAGER);
  // Many orders in this file: give every product enough stock (tests compare stock before/after)
  await db("products").update({ quantity_in_stock: 500 });
});

after(async () => {
  await api?.close();
});

// ---------- customer requests ----------

test("a customer can return some of the delivered items; nothing changes until approval", async () => {
  // Example B: 2 x 10-Inch Ported Subwoofer (18,749.90) + 1 x Dynamic Broadcast Microphone (9,990.00)
  const { cookie, order, orderItemId } = await deliveredOrder([[10, 2], [11, 1]]);
  assert.equal(order.total, "47489.80");
  const stock = await stockOf(10);

  const res = await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(10), quantity: 1 }], { reason: "Too much bass" });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const { returnRequest } = res.body;
  assert.equal(returnRequest.status, "requested");
  assert.equal(returnRequest.refundAmount, "18749.90");
  assert.equal(returnRequest.reason, "Too much bass");
  assert.deepEqual(returnRequest.items.map((it) => [it.productId, it.quantity, it.unitPrice]), [[10, 1, "18749.90"]]);
  assert.equal(returnRequest.refund, null);
  assert.equal(await stockOf(10), stock, "stock only comes back after approval");

  const detail = await api.request("GET", `/orders/${order.id}`, { cookie });
  assert.deepEqual(detail.body.order.returns.map((r) => [r.id, r.status]), [[returnRequest.id, "requested"]]);
});

test("returns cannot exceed what was bought, across several requests", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[10, 2]]);
  const item = orderItemId(10);
  assert.equal((await requestReturn(cookie, order.id, [{ orderItemId: item, quantity: 1 }])).status, 201);
  const second = await requestReturn(cookie, order.id, [{ orderItemId: item, quantity: 1 }]);
  assert.equal(second.status, 201);

  const third = await requestReturn(cookie, order.id, [{ orderItemId: item, quantity: 1 }]);
  assert.equal(third.status, 409);
  assert.equal(third.body.error.code, "RETURN_QUANTITY_EXCEEDED");
  assert.deepEqual(third.body.error.returnable, [{ orderItemId: item, returnable: 0 }]);

  const tooMany = await requestReturn(cookie, order.id, [{ orderItemId: item, quantity: 3 }]);
  assert.equal(tooMany.status, 409);
});

test("two return requests at the same moment cannot together exceed the bought quantity", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[10, 1]]);
  const items = [{ orderItemId: orderItemId(10), quantity: 1 }];
  const results = await Promise.all([requestReturn(cookie, order.id, items), requestReturn(cookie, order.id, items)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
});

test("only delivered orders can be returned", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[11, 1]], { deliver: false });
  const items = [{ orderItemId: orderItemId(11), quantity: 1 }];
  const processing = await requestReturn(cookie, order.id, items);
  assert.equal(processing.status, 409);
  assert.deepEqual([processing.body.error.code, processing.body.error.currentStatus], ["ORDER_NOT_DELIVERED", "processing"]);

  await api.request("PATCH", `/orders/${order.id}/status`, { cookie: manager, body: { status: "in_transit" } });
  assert.equal((await requestReturn(cookie, order.id, items)).body.error.currentStatus, "in_transit");
});

test("example C: the 30-day window is counted from purchase, to the second", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[11, 1]]);
  const items = [{ orderItemId: orderItemId(11), quantity: 1 }];

  // Bought 30 days and 1 minute ago: closed
  await db("orders").where({ id: order.id }).update({ created_at: db.raw("NOW() - INTERVAL 30 DAY - INTERVAL 1 MINUTE") });
  const expired = await requestReturn(cookie, order.id, items);
  assert.equal(expired.status, 409);
  assert.equal(expired.body.error.code, "RETURN_WINDOW_EXPIRED");
  assert.ok(expired.body.error.deadline);
  assert.ok(new Date(expired.body.error.deadline) < new Date());

  // Bought 29 days and 23 hours ago: still open
  await db("orders").where({ id: order.id }).update({ created_at: db.raw("NOW() - INTERVAL 29 DAY - INTERVAL 23 HOUR") });
  assert.equal((await requestReturn(cookie, order.id, items)).status, 201);
});

test("the request key: a retry returns the first answer, a different body is refused", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[10, 2]]);
  const requestKey = randomUUID();
  const items = [{ orderItemId: orderItemId(10), quantity: 1 }];
  const first = await requestReturn(cookie, order.id, items, { requestKey });
  const again = await requestReturn(cookie, order.id, items, { requestKey });
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal(again.body.returnRequest.id, first.body.returnRequest.id);
  assert.equal(await db("return_requests").where({ order_id: order.id }).count({ n: "id" }).first().then((r) => Number(r.n)), 1);

  const changed = await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(10), quantity: 2 }], { requestKey });
  assert.equal(changed.status, 422);
  assert.equal(changed.body.error.code, "REQUEST_KEY_REUSED");
});

test("only the owner can return items: another customer 404, guests 401, staff 403, foreign items 400", async () => {
  const { order, orderItemId } = await deliveredOrder([[11, 1]]);
  const items = [{ orderItemId: orderItemId(11), quantity: 1 }];
  const stranger = await registerCustomer(api, `stranger-${randomUUID().slice(0, 8)}@example.test`);
  assert.equal((await requestReturn(stranger.cookie, order.id, items)).status, 404);
  assert.equal((await requestReturn(null, order.id, items)).status, 401);
  assert.equal((await requestReturn(sales, order.id, items)).status, 403);

  const mine = await deliveredOrder([[11, 1]]);
  const foreign = await requestReturn(mine.cookie, mine.order.id, items); // an item of someone else's order
  assert.equal(foreign.status, 400);
  assert.ok(foreign.body.error.fields.items);
});

// ---------- sales-manager decisions ----------

const decide = (action, returnId, body) => api.request("POST", `/sales/returns/${returnId}/${action}`, { cookie: sales, body });

test("example B: receive then approve restores stock once and refunds the paid price; the whole order can come back in parts", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[10, 2], [11, 1]]); // 47,489.80
  const stock10 = await stockOf(10);
  const stock11 = await stockOf(11);

  const first = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(10), quantity: 1 }])).body.returnRequest;
  const received = await decide("receive", first.id);
  assert.equal(received.status, 200);
  assert.equal(received.body.returnRequest.status, "received");
  assert.ok(received.body.returnRequest.receivedAt);

  const approved = await decide("approve", first.id);
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  assert.equal(approved.body.returnRequest.status, "refunded");
  assert.deepEqual([approved.body.refund.kind, approved.body.refund.amount, approved.body.refund.status], ["return", "18749.90", "completed"]);
  assert.equal(await stockOf(10), stock10 + 1);

  // Later: the microphone and the second subwoofer
  const second = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(11), quantity: 1 }, { orderItemId: orderItemId(10), quantity: 1 }])).body.returnRequest;
  assert.equal(second.refundAmount, "28739.90");
  await decide("receive", second.id);
  const secondApproved = await decide("approve", second.id);
  assert.equal(secondApproved.body.refund.amount, "28739.90");
  assert.equal(await stockOf(10), stock10 + 2);
  assert.equal(await stockOf(11), stock11 + 1);

  // Everything paid is refunded, and nothing more can be returned
  const refunds = await db("refunds").where({ order_id: order.id, kind: "return" }).pluck("amount");
  assert.deepEqual(refunds.sort(), ["18749.90", "28739.90"]);
  const third = await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(10), quantity: 1 }]);
  assert.equal(third.body.error.code, "RETURN_QUANTITY_EXCEEDED");

  const detail = await api.request("GET", `/orders/${order.id}`, { cookie });
  assert.equal(detail.body.order.status, "delivered", "returns do not change the order status");
  assert.deepEqual(detail.body.order.refunds.map((r) => r.amount).sort(), ["18749.90", "28739.90"]);
});

test("example D: a purchase made at a discount is refunded at the discounted price after the campaign ends", async () => {
  // Closed-Back Studio Reference Headphones (product 9), list 24,990.00, 20% off -> 19,992.00
  const campaign = await api.request("POST", "/sales/discounts", { cookie: sales, body: { requestKey: randomUUID(), rate: 20, productIds: [9] } });
  assert.equal(campaign.status, 201, JSON.stringify(campaign.body));
  const { cookie, order, orderItemId } = await deliveredOrder([[9, 1]]);
  assert.equal(order.items[0].unitPrice, "19992.00");

  assert.equal((await api.request("POST", `/sales/discounts/${campaign.body.campaign.id}/end`, { cookie: sales })).status, 200);
  assert.equal((await db("products").where({ id: 9 }).first("price")).price, "24990.00");

  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(9), quantity: 1 }])).body.returnRequest;
  assert.equal(request.refundAmount, "19992.00");
  await decide("receive", request.id);
  const approved = await decide("approve", request.id);
  assert.equal(approved.body.refund.amount, "19992.00");
});

test("example E: repeated and simultaneous approvals refund once and restore stock once", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[2, 1]]); // Dolby Atmos 7.1.4 Soundbar, 64,900.00
  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(2), quantity: 1 }])).body.returnRequest;
  await decide("receive", request.id);
  const stock = await stockOf(2);
  const paidBefore = realBank.refundCount();

  const results = await Promise.all([decide("approve", request.id), decide("approve", request.id)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.deepEqual(results.map((r) => r.body.replayed).sort(), [false, true]);
  assert.equal(results[0].body.refund.id, results[1].body.refund.id);

  const again = await decide("approve", request.id);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal(await stockOf(2), stock + 1, "stock came back exactly once");
  // A replay may ask the bank again while the first payment is still running; the bank pays a refund key once
  assert.equal(realBank.refundCount(), paidBefore + 1, "the bank paid exactly once");
  assert.equal(await db("refunds").where({ return_request_id: request.id }).count({ n: "id" }).first().then((r) => Number(r.n)), 1);

  const reject = await decide("reject", request.id, { reason: "Changed my mind" });
  assert.equal(reject.status, 409);
  assert.deepEqual([reject.body.error.code, reject.body.error.currentStatus], ["RETURN_ALREADY_DECIDED", "refunded"]);
});

test("approval needs the product back first; receiving twice is safe", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[11, 1]]);
  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(11), quantity: 1 }])).body.returnRequest;
  const early = await decide("approve", request.id);
  assert.equal(early.status, 409);
  assert.equal(early.body.error.code, "RETURN_NOT_RECEIVED");
  assert.equal(await db("refunds").where({ return_request_id: request.id }).count({ n: "id" }).first().then((r) => Number(r.n)), 0);

  assert.equal((await decide("receive", request.id)).body.replayed, false);
  const twice = await decide("receive", request.id);
  assert.equal(twice.status, 200);
  assert.equal(twice.body.replayed, true);
});

test("a rejection needs a reason, returns nothing to stock, frees the quantity and cannot be approved later", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[10, 1]]);
  const item = orderItemId(10);
  const request = (await requestReturn(cookie, order.id, [{ orderItemId: item, quantity: 1 }])).body.returnRequest;
  await decide("receive", request.id);
  const stock = await stockOf(10);

  assert.equal((await decide("reject", request.id, {})).status, 400);
  const rejected = await decide("reject", request.id, { reason: "The speaker cabinet is scratched" });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.body.returnRequest.status, "rejected");
  assert.equal(rejected.body.returnRequest.rejectionReason, "The speaker cabinet is scratched");
  assert.equal(await stockOf(10), stock);

  const late = await decide("approve", request.id);
  assert.equal(late.status, 409);
  assert.equal(late.body.error.code, "RETURN_ALREADY_DECIDED");

  // The rejected unit can be asked for again
  assert.equal((await requestReturn(cookie, order.id, [{ orderItemId: item, quantity: 1 }])).status, 201);
});

test("only sales managers decide; the list can be filtered by status", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[11, 1]]);
  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(11), quantity: 1 }])).body.returnRequest;
  for (const [who, status] of [[null, 401], [cookie, 403], [manager, 403]]) {
    assert.equal((await api.request("GET", "/sales/returns", { cookie: who })).status, status);
    assert.equal((await api.request("POST", `/sales/returns/${request.id}/receive`, { cookie: who })).status, status);
    assert.equal((await api.request("POST", `/sales/returns/${request.id}/approve`, { cookie: who })).status, status);
  }
  assert.equal((await db("return_requests").where({ id: request.id }).first("status")).status, "requested");

  const list = await api.request("GET", "/sales/returns?status=requested", { cookie: sales });
  assert.equal(list.status, 200);
  assert.ok(list.body.returns.every((r) => r.status === "requested"));
  const mine = list.body.returns.find((r) => r.id === request.id);
  assert.deepEqual([mine.orderId, mine.refundAmount, mine.items[0].unitPrice], [order.id, "9990.00", "9990.00"]);
  assert.equal((await api.request("GET", "/sales/returns?status=lost", { cookie: sales })).status, 400);
  assert.equal((await decide("receive", 999999)).status, 404);
});

test("refunded units do not count towards popularity", async () => {
  // Product 5 has no other sales in this file; 40 units make it the clear best seller
  const { cookie, order, orderItemId } = await deliveredOrder([[5, 40]]);
  const ranking = async () => (await api.request("GET", "/products?sort=popularity&pageSize=50")).body.map((p) => p.id);
  assert.equal((await ranking())[0], 5, "40 units make it the most popular");

  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(5), quantity: 40 }])).body.returnRequest;
  await decide("receive", request.id);
  assert.equal((await ranking())[0], 5, "a return that is not refunded still counts");
  await decide("approve", request.id);
  assert.notEqual((await ranking())[0], 5, "once refunded, the units are no longer sales");
});

// ---------- customer email ----------

// The email is sent after the approval has answered; wait until attempt number `attempt` has finished
async function emailSettles(returnId, attempt = 1) {
  for (let i = 0; i < 60; i += 1) {
    const row = await db("return_requests").where({ id: returnId }).first("email_status", "email_attempts");
    if (row.email_attempts >= attempt && (row.email_status === "sent" || row.email_status === "failed")) return row.email_status;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("email did not settle");
}

test("the customer is emailed the refunded amount once, even when the approval is repeated", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[11, 2]]);
  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(11), quantity: 2 }])).body.returnRequest;
  await decide("receive", request.id);
  await decide("approve", request.id);
  assert.equal(await emailSettles(request.id), "sent");

  await decide("approve", request.id);
  await new Promise((r) => setTimeout(r, 150));
  const mine = sentEmails.filter((m) => m.subject.includes(`return #${request.id} `));
  assert.equal(mine.length, 1, "a repeated approval sends no second email");
  assert.match(mine[0].text, /Refunded: 19980\.00 TRY/);
  assert.match(mine[0].text, /2 x Dynamic Broadcast Microphone at 9990\.00 TRY/);
  assert.ok(!/4242/.test(mine[0].text), "no card data in the email");
});

test("a failed refund email is stored and sent when the approval is repeated", async () => {
  const { cookie, order, orderItemId } = await deliveredOrder([[11, 1]]);
  const request = (await requestReturn(cookie, order.id, [{ orderItemId: orderItemId(11), quantity: 1 }])).body.returnRequest;
  await decide("receive", request.id);
  mailControl.fail = true;
  try {
    await decide("approve", request.id);
    assert.equal(await emailSettles(request.id), "failed");
  } finally {
    mailControl.fail = false;
  }
  const failed = await db("return_requests").where({ id: request.id }).first("status", "email_last_error");
  assert.deepEqual([failed.status, failed.email_last_error], ["refunded", "ECONNREFUSED"], "the refund itself stays approved");

  await decide("approve", request.id);
  assert.equal(await emailSettles(request.id, 2), "sent");
});
