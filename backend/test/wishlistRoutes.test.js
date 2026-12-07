// HTTP tests for the wishlist routes with a fake store and a fake session (no database needed)
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createWishlistRouter, parseProductId } = require("../wishlist/wishlistRoutes");
const { toItem } = require("../wishlist/wishlistStore");
const { errorHandler } = require("../http/errorHandler");

const EMPTY = { items: [] };

// The "X-Test-User" header stands in for a real login: "7:customer"
function fakeSession(req, res, next) {
  const header = req.get("X-Test-User");
  if (header) {
    const [id, role] = header.split(":");
    req.session = { user: { id: Number(id), role } };
  }
  next();
}

async function startApp(t, overrides = {}) {
  const calls = [];
  const store = {
    getWishlist: async (...args) => (calls.push(["getWishlist", ...args]), EMPTY),
    saveItem: async (...args) => (calls.push(["saveItem", ...args]), true),
    removeItem: async (...args) => (calls.push(["removeItem", ...args]), undefined),
    ...overrides,
  };
  const app = express();
  app.use(express.json());
  app.use(fakeSession);
  app.use("/wishlist", createWishlistRouter({ store }));
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://localhost:${server.address().port}`;
  const request = (method, path, { user = "7:customer", body } = {}) =>
    fetch(base + path, {
      method,
      headers: {
        ...(user ? { "X-Test-User": user } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
  return { request, calls };
}

test("parseProductId accepts positive whole numbers up to the INT UNSIGNED limit", () => {
  assert.equal(parseProductId("12"), 12);
  assert.equal(parseProductId("4294967295"), 4294967295);
  for (const bad of ["0", "-1", "1.5", "abc", "03", "1e3", "4294967296", "", undefined]) {
    assert.equal(parseProductId(bad), null, String(bad));
  }
});

test("guests get 401 and staff get 403 on every wishlist route", async (t) => {
  const { request, calls } = await startApp(t);
  for (const [method, path] of [["GET", "/wishlist"], ["PUT", "/wishlist/items/3"], ["DELETE", "/wishlist/items/3"]]) {
    assert.equal((await request(method, path, { user: null })).status, 401, `${method} guest`);
    assert.equal((await request(method, path, { user: "2:sales_manager" })).status, 403, `${method} staff`);
  }
  assert.equal(calls.length, 0);
});

test("GET /wishlist uses the customer from the session and is never cached", async (t) => {
  const { request, calls } = await startApp(t);
  const res = await request("GET", "/wishlist");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { wishlist: EMPTY });
  assert.deepEqual(calls, [["getWishlist", 7]]);
});

test("PUT saves for the session customer and ignores any customer ID in the body", async (t) => {
  const { request, calls } = await startApp(t);
  const res = await request("PUT", "/wishlist/items/3", { body: { customerId: 99 } });
  assert.equal(res.status, 200);
  assert.deepEqual(calls, [["saveItem", 7, 3], ["getWishlist", 7]]);
});

test("PUT for a missing or removed product is 404 PRODUCT_NOT_FOUND", async (t) => {
  const { request } = await startApp(t, { saveItem: async () => false });
  const res = await request("PUT", "/wishlist/items/3");
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error.code, "PRODUCT_NOT_FOUND");
});

test("PUT with a non-numeric product ID is 404 without touching the store", async (t) => {
  const { request, calls } = await startApp(t);
  assert.equal((await request("PUT", "/wishlist/items/abc")).status, 404);
  assert.equal(calls.length, 0);
});

test("DELETE removes for the session customer; an invalid ID just returns the list", async (t) => {
  const { request, calls } = await startApp(t);
  assert.equal((await request("DELETE", "/wishlist/items/3")).status, 200);
  assert.equal((await request("DELETE", "/wishlist/items/abc")).status, 200);
  assert.deepEqual(calls, [["removeItem", 7, 3], ["getWishlist", 7], ["getWishlist", 7]]);
});

test("unexpected store errors become 500 without details", async (t) => {
  const { request } = await startApp(t, {
    getWishlist: async () => {
      throw new Error("ECONNREFUSED secret");
    },
  });
  const original = console.error;
  console.error = () => {};
  t.after(() => (console.error = original));
  const res = await request("GET", "/wishlist");
  assert.equal(res.status, 500);
  assert.doesNotMatch(await res.text(), /ECONNREFUSED|secret/);
});

test("toItem: removed products are unavailable, zero stock is available but not in stock", () => {
  const row = {
    product_id: 3,
    name: "Studio Monitor",
    image: "speaker.jpg",
    price: "1499.90",
    currency: "TRY",
    quantity_in_stock: 0,
    is_active: 1,
    created_at: "2026-12-07T10:00:00.000Z",
  };
  assert.deepEqual(toItem(row), {
    productId: 3,
    name: "Studio Monitor",
    image: "speaker.jpg",
    price: "1499.90",
    currency: "TRY",
    quantityInStock: 0,
    available: true,
    inStock: false,
    savedAt: "2026-12-07T10:00:00.000Z",
  });
  const removed = toItem({ ...row, quantity_in_stock: 5, is_active: 0 });
  assert.equal(removed.available, false);
  assert.equal(removed.inStock, false);
});
