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
const realBank = createMockBank();
const bankControl = { refundCalls: 0 };
const bank = {
  charge: (args) => realBank.charge(args),
  void: (ref) => realBank.void(ref),
  async refund(args) {
    bankControl.refundCalls += 1;
    return realBank.refund(args);
  },
};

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
        sentEmails.push(message);
      },
    },
  });
  manager = await login(DEV_PRODUCT_MANAGER);
  sales = await login(DEV_SALES_MANAGER);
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
