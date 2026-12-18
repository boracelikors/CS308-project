// HTTP tests for the sales manager discount routes with a fake store and session
// (no database needed). The role is checked on the server for every route.
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createSalesRouter } = require("../discounts/discountRoutes");
const { DiscountError } = require("../discounts/discountStore");
const { errorHandler } = require("../http/errorHandler");

// "X-Test-User: 5:sales_manager" stands in for a real login
function fakeSession(req, res, next) {
  const header = req.get("X-Test-User");
  if (header) {
    const [id, role] = header.split(":");
    req.session = { user: { id: Number(id), role } };
  }
  next();
}

const SM = "5:sales_manager";
const BODY = { requestKey: "0b6f3c1e-9f53-4a43-9a43-5b8e8b1f0a11", rate: 20, productIds: [2, 1] };
const CAMPAIGN = { id: 4, ratePercent: 20, status: "active", products: [], notifications: { total: 0 } };

async function startApp(t, overrides = {}) {
  const calls = [];
  const created = [];
  const store = {
    listSalesProducts: async () => [{ id: 1, name: "Speaker" }],
    listCampaigns: async () => [CAMPAIGN],
    createCampaign: async () => ({ campaign: CAMPAIGN, replayed: false }),
    endCampaign: async () => ({ ...CAMPAIGN, status: "ended" }),
    mailConfigured: () => true,
    sendNotifications: async () => CAMPAIGN,
    ...overrides,
  };
  const recording = {};
  for (const [name, fn] of Object.entries(store)) {
    recording[name] = (...args) => {
      calls.push([name, ...args]);
      return fn(...args);
    };
  }
  const app = express();
  app.use(express.json());
  app.use(fakeSession);
  app.use("/sales", createSalesRouter({ store: recording, onCampaignCreated: (id) => created.push(id) }));
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const base = `http://localhost:${server.address().port}`;
  async function request(method, path, { user, body } = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(user ? { "X-Test-User": user } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, headers: res.headers, body: text ? JSON.parse(text) : null };
  }
  return { request, calls, created };
}

const ROUTES = [
  ["GET", "/sales/products"],
  ["GET", "/sales/discounts"],
  ["POST", "/sales/discounts", BODY],
  ["POST", "/sales/discounts/4/end"],
  ["POST", "/sales/discounts/4/notifications/send"],
];

test("guests get 401 and every other role gets 403 on every route; the store is never called", async (t) => {
  const { request, calls } = await startApp(t);
  for (const [method, path, body] of ROUTES) {
    assert.equal((await request(method, path, { body })).status, 401, `${method} ${path} as guest`);
    for (const role of ["customer", "product_manager", "support_agent"]) {
      const res = await request(method, path, { user: `9:${role}`, body });
      assert.equal(res.status, 403, `${method} ${path} as ${role}`);
      assert.equal(res.body.error.code, "FORBIDDEN");
    }
  }
  assert.deepEqual(calls, []);
});

test("a sales manager can use every route and responses are not cached", async (t) => {
  const { request } = await startApp(t);
  for (const [method, path, body] of ROUTES) {
    const res = await request(method, path, { user: SM, body });
    assert.ok(res.status === 200 || res.status === 201, `${method} ${path}: ${res.status}`);
    assert.equal(res.headers.get("cache-control"), "no-store");
  }
});

test("a new discount answers 201, uses the session user and starts the emails", async (t) => {
  const { request, calls, created } = await startApp(t);
  const res = await request("POST", "/sales/discounts", { user: SM, body: { ...BODY, managerId: 99 } });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { campaign: CAMPAIGN, replayed: false });
  // The manager ID comes from the session, never from the body; product IDs are sorted
  assert.deepEqual(calls, [["createCampaign", 5, { requestKey: BODY.requestKey, rate: 20, productIds: [1, 2] }]]);
  assert.deepEqual(created, [4]);
});

test("a repeated request answers 200 with the same campaign and starts no new emails", async (t) => {
  const { request, created } = await startApp(t, {
    createCampaign: async () => ({ campaign: CAMPAIGN, replayed: true }),
  });
  const res = await request("POST", "/sales/discounts", { user: SM, body: BODY });
  assert.equal(res.status, 200);
  assert.equal(res.body.replayed, true);
  assert.deepEqual(created, []);
});

test("invalid input answers 400 with field messages and never reaches the store", async (t) => {
  const { request, calls } = await startApp(t);
  const res = await request("POST", "/sales/discounts", { user: SM, body: { rate: 95, productIds: [] } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
  assert.deepEqual(Object.keys(res.body.error.fields).sort(), ["productIds", "rate", "requestKey"]);
  assert.deepEqual(calls, []);
});

test("store errors keep their status and details", async (t) => {
  const { request } = await startApp(t, {
    createCampaign: async () => {
      throw new DiscountError("ALREADY_DISCOUNTED", 409, "Some products already have a discount.", { productIds: [2] });
    },
  });
  const res = await request("POST", "/sales/discounts", { user: SM, body: BODY });
  assert.equal(res.status, 409);
  assert.deepEqual(res.body.error, { code: "ALREADY_DISCOUNTED", message: "Some products already have a discount.", productIds: [2] });
});

test("unknown campaign IDs answer 404", async (t) => {
  const { request } = await startApp(t, { sendNotifications: async () => null });
  for (const path of ["/sales/discounts/abc/end", "/sales/discounts/0/end", "/sales/discounts/7/notifications/send"]) {
    const res = await request("POST", path, { user: SM });
    assert.equal(res.status, 404, path);
    assert.equal(res.body.error.code, "CAMPAIGN_NOT_FOUND");
  }
});

test("sending emails without an SMTP server answers 503 MAIL_NOT_CONFIGURED", async (t) => {
  const { request, calls } = await startApp(t, { mailConfigured: () => false });
  const res = await request("POST", "/sales/discounts/4/notifications/send", { user: SM });
  assert.equal(res.status, 503);
  assert.equal(res.body.error.code, "MAIL_NOT_CONFIGURED");
  assert.deepEqual(calls.filter(([name]) => name === "sendNotifications"), []);
});
