// Order cancellation end to end over HTTP with MySQL (SCRUM-82).
// Contract: docs/sprint-4-cancellations-returns.md, section 1. Run with: npm run test:db
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { db, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER } = require("../db/seeds/02_dev_accounts");
const { createMockBank } = require("../payment/mockBank");

const PAYMENT = { cardholderName: "Cancel Tester", cardNumber: "4242424242424242", expiryMonth: 12, expiryYear: 2099, cvc: "123" };

let api;
let manager;
let emailCount = 0;
// The real mock bank, with a switch that makes refunds fail and a counter of paid refunds
const realBank = createMockBank();
const bankControl = { failRefunds: false, refundCalls: 0 };
const bank = {
  charge: (args) => realBank.charge(args),
  void: (ref) => realBank.void(ref),
  async refund(args) {
    bankControl.refundCalls += 1;
    if (bankControl.failRefunds) return { approved: false, reason: "bank_unavailable" };
    return realBank.refund(args);
  },
};

const stockOf = async (id) => (await db("products").where({ id }).first("quantity_in_stock")).quantity_in_stock;

// Buys items ([productId, quantity]) for a new customer; returns { cookie, orderId }
async function buy(items, email = `cancel-${randomUUID().slice(0, 8)}@example.test`) {
  const { cookie } = await registerCustomer(api, email);
  let subtotal;
  for (const [productId, quantity] of items) {
    const res = await api.request("POST", "/cart/items", { cookie, body: { productId, quantity } });
    assert.equal(res.status, 200);
    subtotal = res.body.cart.subtotal;
  }
  const res = await api.request("POST", "/checkout", {
    cookie,
    body: { requestKey: randomUUID(), expectedTotal: subtotal, payment: PAYMENT },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return { cookie, orderId: res.body.order.id, total: res.body.order.total };
}

const cancel = (cookie, orderId) => api.request("POST", `/orders/${orderId}/cancel`, { cookie });
const dispatch = (orderId) =>
  api.request("PATCH", `/orders/${orderId}/status`, { cookie: manager, body: { status: "in_transit" } });

before(async () => {
  await resetTestDatabase();
  api = await startTestApp({ bank, mailer: { configured: true, send: async () => (emailCount += 1) } });
  manager = (await api.request("POST", "/auth/login", { body: DEV_PRODUCT_MANAGER })).cookie;
});

after(async () => {
  await api?.close();
});

test("cancelling a processing order restores stock once and refunds the total through the mock bank", async () => {
  const stock10 = await stockOf(10);
  const stock11 = await stockOf(11);
  const { cookie, orderId, total } = await buy([[10, 2], [11, 1]]); // 2 x 18,749.90 + 9,990.00
  assert.equal(total, "47489.80");
  assert.equal(await stockOf(10), stock10 - 2);

  const res = await cancel(cookie, orderId);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const { order, refund, replayed } = res.body;
  assert.equal(replayed, false);
  assert.equal(order.status, "cancelled");
  assert.ok(order.cancelledAt);
  assert.deepEqual(
    { kind: refund.kind, amount: refund.amount, currency: refund.currency, status: refund.status },
    { kind: "cancellation", amount: "47489.80", currency: "TRY", status: "completed" }
  );
  assert.ok(refund.completedAt);
  assert.equal(await stockOf(10), stock10);
  assert.equal(await stockOf(11), stock11);

  const row = await db("refunds").where({ id: refund.id }).first();
  assert.match(row.bank_reference, /^MOCK-REFUND-/);

  // The customer sees the cancellation and its refund on the order page
  const detail = await api.request("GET", `/orders/${orderId}`, { cookie });
  assert.equal(detail.body.order.status, "cancelled");
  assert.deepEqual(detail.body.order.refunds.map((r) => [r.kind, r.amount, r.status]), [["cancellation", "47489.80", "completed"]]);
});

test("a retry returns the same order and refund without a second stock return or payment", async () => {
  const stockBefore = await stockOf(13);
  const { cookie, orderId } = await buy([[13, 1]]);
  const first = await cancel(cookie, orderId);
  const callsAfterFirst = bankControl.refundCalls;

  const again = await cancel(cookie, orderId);
  assert.equal(again.status, 200);
  assert.equal(again.headers.get("idempotent-replayed"), "true");
  assert.equal(again.body.replayed, true);
  assert.equal(again.body.refund.id, first.body.refund.id);
  assert.equal(bankControl.refundCalls, callsAfterFirst, "a paid refund is not sent to the bank again");
  assert.equal(await stockOf(13), stockBefore, "stock came back exactly once");
  assert.equal(await db("refunds").where({ order_id: orderId }).count({ n: "id" }).first().then((r) => Number(r.n)), 1);
});

test("two cancel requests at the same moment cancel once", async () => {
  const stockBefore = await stockOf(9);
  const { cookie, orderId } = await buy([[9, 2]]);
  const results = await Promise.all([cancel(cookie, orderId), cancel(cookie, orderId)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  assert.deepEqual(results.map((r) => r.body.replayed).sort(), [false, true]);
  assert.equal(results[0].body.refund.id, results[1].body.refund.id);
  assert.equal(await stockOf(9), stockBefore);
});

test("cancel and a simultaneous dispatch: exactly one wins and the data stays consistent", async () => {
  const outcomes = new Set();
  for (let round = 0; round < 6; round += 1) {
    const stockBefore = await stockOf(14);
    const { cookie, orderId } = await buy([[14, 1]]);
    const [cancelled, dispatched] = await Promise.all([cancel(cookie, orderId), dispatch(orderId)]);
    const order = await db("orders").where({ id: orderId }).first();
    const refunds = await db("refunds").where({ order_id: orderId });

    if (cancelled.status === 200) {
      outcomes.add("cancel won");
      assert.equal(dispatched.status, 409);
      assert.equal(dispatched.body.error.code, "INVALID_STATUS_TRANSITION");
      assert.equal(order.status, "cancelled");
      assert.equal(await stockOf(14), stockBefore);
      assert.equal(refunds.length, 1);
    } else {
      outcomes.add("dispatch won");
      assert.equal(cancelled.status, 409);
      assert.equal(cancelled.body.error.code, "ORDER_NOT_CANCELLABLE");
      assert.equal(dispatched.status, 200);
      assert.equal(order.status, "in_transit");
      assert.equal(await stockOf(14), stockBefore - 1);
      assert.equal(refunds.length, 0);
    }
  }
  assert.ok(outcomes.size >= 1);
});

test("orders in transit or delivered cannot be cancelled; nothing changes", async () => {
  const { cookie, orderId } = await buy([[11, 1]]);
  assert.equal((await dispatch(orderId)).status, 200);
  const stock = await stockOf(11);
  const inTransit = await cancel(cookie, orderId);
  assert.equal(inTransit.status, 409);
  assert.equal(inTransit.body.error.currentStatus, "in_transit");

  await api.request("PATCH", `/orders/${orderId}/status`, { cookie: manager, body: { status: "delivered" } });
  const delivered = await cancel(cookie, orderId);
  assert.equal(delivered.status, 409);
  assert.equal(delivered.body.error.currentStatus, "delivered");
  assert.equal(await stockOf(11), stock);
  assert.equal(await db("refunds").where({ order_id: orderId }).count({ n: "id" }).first().then((r) => Number(r.n)), 0);
});

test("a cancelled order can never be shipped", async () => {
  const { cookie, orderId } = await buy([[11, 1]]);
  await cancel(cookie, orderId);
  const res = await dispatch(orderId);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.currentStatus, "cancelled");
});

test("only the owner can cancel: another customer gets 404, guests 401, staff 403", async () => {
  const { orderId } = await buy([[11, 1]]);
  const stranger = await registerCustomer(api, `stranger-${randomUUID().slice(0, 8)}@example.test`);
  const other = await cancel(stranger.cookie, orderId);
  assert.equal(other.status, 404);
  assert.equal(other.body.error.code, "ORDER_NOT_FOUND");
  assert.equal((await cancel(null, orderId)).status, 401);
  assert.equal((await cancel(manager, orderId)).status, 403);
  assert.equal((await db("orders").where({ id: orderId }).first("status")).status, "processing");
});

test("a bank failure keeps the cancellation; repeating the request pays the refund", async () => {
  const stockBefore = await stockOf(12);
  const { cookie, orderId } = await buy([[12, 1]]);
  bankControl.failRefunds = true;
  let res;
  try {
    res = await cancel(cookie, orderId);
  } finally {
    bankControl.failRefunds = false;
  }
  assert.equal(res.status, 200);
  assert.equal(res.body.order.status, "cancelled");
  assert.equal(res.body.refund.status, "failed");
  assert.equal(await stockOf(12), stockBefore, "stock is back even though the bank failed");
  const failed = await db("refunds").where({ id: res.body.refund.id }).first();
  assert.equal(failed.last_error, "bank_unavailable");

  const retry = await cancel(cookie, orderId);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.refund.id, res.body.refund.id);
  assert.equal(retry.body.refund.status, "completed");
  assert.equal(await stockOf(12), stockBefore, "the retry does not return stock again");
});

test("the database refuses a second cancellation refund for the same order", async () => {
  const { cookie, orderId } = await buy([[11, 1]]);
  await cancel(cookie, orderId);
  await assert.rejects(
    db("refunds").insert({ order_id: orderId, kind: "cancellation", cancelled_order_id: orderId, amount: "1.00" }),
    (err) => err.code === "ER_DUP_ENTRY"
  );
  await assert.rejects(
    db("orders").where({ id: orderId }).update({ status: "processing" }),
    (err) => err.code === "ER_CHECK_CONSTRAINT_VIOLATED",
    "cancelled_at is only allowed on cancelled orders"
  );
});

test("cancelled orders leave the delivery list", async () => {
  const { cookie, orderId } = await buy([[11, 1]]);
  const listed = async () => (await api.request("GET", "/deliveries", { cookie: manager })).body.deliveries.some((d) => d.orderId === orderId);
  assert.equal(await listed(), true);
  await cancel(cookie, orderId);
  assert.equal(await listed(), false);
  const filtered = await api.request("GET", "/deliveries?status=cancelled", { cookie: manager });
  assert.equal(filtered.status, 400, "the delivery department has no cancelled filter");
});

test("cancelled sales do not count towards popularity", async () => {
  // Product 6 has no other sales in this file: 3 units make it the most popular product
  const { cookie, orderId } = await buy([[6, 3]]);
  const ranking = async () => {
    const res = await api.request("GET", "/products?sort=popularity&pageSize=50");
    return res.body.map((p) => p.id);
  };
  assert.equal((await ranking())[0], 6);

  await cancel(cookie, orderId);
  const after = await ranking();
  const sold = await db("order_items as oi")
    .join("orders as o", "o.id", "oi.order_id")
    .whereNot("o.status", "cancelled")
    .distinct("oi.product_id")
    .pluck("oi.product_id");
  for (const productId of sold) {
    assert.ok(after.indexOf(productId) < after.indexOf(6), `product ${productId} with real sales must rank above product 6`);
  }
});
