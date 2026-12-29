// HTTP tests for the sales-manager return endpoints with a fake store and session (SCRUM-83). No database.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createSalesReturnRouter } = require("../returns/returnRoutes");
const { ReturnError } = require("../returns/returnStore");
const { errorHandler } = require("../http/errorHandler");

function fakeSession(req, res, next) {
  const header = req.get("X-Test-User");
  if (header) {
    const [id, role] = header.split(":");
    req.session = { user: { id: Number(id), role } };
  }
  next();
}

const SM = "4:sales_manager";
const RESULT = { returnRequest: { id: 7, status: "refunded" }, refund: { id: 2, amount: "64900.00" }, replayed: false };

async function startApp(t, overrides = {}) {
  const calls = [];
  const refunded = [];
  const base = {
    listReturns: async () => [],
    receiveReturn: async () => ({ returnRequest: { id: 7, status: "received" }, replayed: false }),
    approveReturn: async () => RESULT,
    rejectReturn: async () => ({ returnRequest: { id: 7, status: "rejected" }, replayed: false }),
    ...overrides,
  };
  const store = {};
  for (const [name, fn] of Object.entries(base)) {
    store[name] = async (...args) => {
      calls.push([name, ...args]);
      return fn(...args);
    };
  }
  const app = express();
  app.use(express.json());
  app.use(fakeSession);
  app.use("/sales/returns", createSalesReturnRouter({ store, onRefunded: (id) => refunded.push(id) }));
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const url = `http://localhost:${server.address().port}`;
  const request = async (method, path, { user = SM, body } = {}) => {
    const res = await fetch(url + path, {
      method,
      headers: { ...(user ? { "X-Test-User": user } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, headers: res.headers, body: await res.json() };
  };
  return { request, calls, refunded };
}

test("only sales managers: guests 401, every other role 403, nothing reaches the store", async (t) => {
  const { request, calls } = await startApp(t);
  for (const [method, path] of [["GET", "/sales/returns"], ["POST", "/sales/returns/7/receive"], ["POST", "/sales/returns/7/approve"], ["POST", "/sales/returns/7/reject"]]) {
    assert.equal((await request(method, path, { user: null })).status, 401);
    for (const role of ["customer", "product_manager", "support_agent"]) {
      const body = method === "POST" ? { reason: "x" } : undefined;
      assert.equal((await request(method, path, { user: `3:${role}`, body })).status, 403, `${path} ${role}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("the manager ID comes from the session and approval triggers the customer email", async (t) => {
  const { request, calls, refunded } = await startApp(t);
  const res = await request("POST", "/sales/returns/7/approve");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, RESULT);
  assert.deepEqual(calls, [["approveReturn", 4, 7]]);
  assert.deepEqual(refunded, [7]);
});

test("replayed decisions are marked; malformed IDs are 404 without a store call", async (t) => {
  const { request, calls } = await startApp(t, { receiveReturn: async () => ({ returnRequest: { id: 7 }, replayed: true }) });
  assert.equal((await request("POST", "/sales/returns/7/receive")).headers.get("Idempotent-Replayed"), "true");
  assert.equal((await request("POST", "/sales/returns/x/approve")).status, 404);
  assert.equal(calls.length, 1);
});

test("rejecting needs a reason; the status filter is checked", async (t) => {
  const { request, calls } = await startApp(t);
  assert.equal((await request("POST", "/sales/returns/7/reject", { body: { reason: " " } })).status, 400);
  assert.equal((await request("GET", "/sales/returns?status=lost")).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await request("POST", "/sales/returns/7/reject", { body: { reason: "Scratched" } })).status, 200);
  assert.deepEqual(calls, [["rejectReturn", 4, 7, { reason: "Scratched" }]]);
});

test("store errors keep their status and details", async (t) => {
  const { request } = await startApp(t, {
    approveReturn: async () => {
      throw new ReturnError("RETURN_NOT_RECEIVED", 409, "Record that the product was received before approving the refund.", {
        currentStatus: "requested",
      });
    },
  });
  const res = await request("POST", "/sales/returns/7/approve");
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.error, {
    code: "RETURN_NOT_RECEIVED",
    message: "Record that the product was received before approving the refund.",
    currentStatus: "requested",
  });
});
