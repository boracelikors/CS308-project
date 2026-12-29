// HTTP tests for POST /orders/:id/cancel with a fake store and session (SCRUM-82). No database.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createOrderRouter } = require("../orders/orderRoutes");
const { OrderError } = require("../orders/orderStore");
const { errorHandler } = require("../http/errorHandler");

function fakeSession(req, res, next) {
  const header = req.get("X-Test-User");
  if (header) {
    const [id, role] = header.split(":");
    req.session = { user: { id: Number(id), role } };
  }
  next();
}

const CANCELLED = { order: { id: 5, status: "cancelled" }, refund: { id: 1, status: "completed" }, replayed: false };

async function startApp(t, cancelOrder = async () => CANCELLED) {
  const calls = [];
  const store = {
    cancelOrder: async (...args) => {
      calls.push(args);
      return cancelOrder(...args);
    },
  };
  const app = express();
  app.use(express.json());
  app.use(fakeSession);
  app.use("/orders", createOrderRouter({ store }));
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://localhost:${server.address().port}`;
  const cancel = async (path, user = "7:customer") => {
    const res = await fetch(base + path, { method: "POST", headers: user ? { "X-Test-User": user } : {} });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  return { cancel, calls };
}

test("only customers can cancel: guests 401, staff 403", async (t) => {
  const { cancel, calls } = await startApp(t);
  assert.equal((await cancel("/orders/5/cancel", null)).status, 401);
  for (const role of ["product_manager", "sales_manager", "support_agent"]) {
    assert.equal((await cancel("/orders/5/cancel", `3:${role}`)).status, 403, role);
  }
  assert.equal(calls.length, 0);
});

test("the customer ID comes from the session and the answer has order and refund", async (t) => {
  const { cancel, calls } = await startApp(t);
  const res = await cancel("/orders/5/cancel");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, CANCELLED);
  assert.deepEqual(calls, [[7, 5]]);
  assert.equal(res.headers.get("Idempotent-Replayed"), null);
});

test("a repeated cancel is marked as replayed", async (t) => {
  const { cancel } = await startApp(t, async () => ({ ...CANCELLED, replayed: true }));
  const res = await cancel("/orders/5/cancel");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("Idempotent-Replayed"), "true");
});

test("malformed IDs are 404 without a store call; other orders are 404 from the store", async (t) => {
  const { cancel, calls } = await startApp(t, async () => {
    throw new OrderError("ORDER_NOT_FOUND", "Order not found.");
  });
  assert.equal((await cancel("/orders/abc/cancel")).status, 404);
  assert.equal(calls.length, 0);
  const res = await cancel("/orders/9/cancel");
  assert.equal(res.status, 404);
  assert.equal(res.body.error.code, "ORDER_NOT_FOUND");
});

test("an order that already left the warehouse is 409 with its current status", async (t) => {
  const { cancel } = await startApp(t, async () => {
    throw new OrderError("ORDER_NOT_CANCELLABLE", "This order is in transit and can no longer be cancelled.", {
      currentStatus: "in_transit",
    });
  });
  const res = await cancel("/orders/5/cancel");
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.error, {
    code: "ORDER_NOT_CANCELLABLE",
    message: "This order is in transit and can no longer be cancelled.",
    currentStatus: "in_transit",
  });
});
