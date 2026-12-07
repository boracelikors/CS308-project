// HTTP tests for catalogue management with a fake store and session (no database needed)
const test = require("node:test");
const assert = require("node:assert/strict");
const express = require("express");
const { createCatalogManagementRouter, createCategoryRouter } = require("../products/catalogManagementRoutes");
const { CatalogError } = require("../products/catalogManagementStore");
const { errorHandler } = require("../http/errorHandler");

// "X-Test-User: 3:product_manager" stands in for a real login
function fakeSession(req, res, next) {
  const header = req.get("X-Test-User");
  if (header) {
    const [id, role] = header.split(":");
    req.session = { user: { id: Number(id), role } };
  }
  next();
}

const PM = "3:product_manager";
const PRODUCT_BODY = {
  categoryId: 1, name: "Monitor", model: "M1", serialNumber: "DEMO-X-1", description: "d",
  quantityInStock: 1, price: "10.00", warrantyStatus: "2 years", distributor: "Demo", image: "speaker.jpg",
};

async function startApp(t, overrides = {}) {
  const calls = [];
  const store = {
    listActiveCategories: async () => [{ id: 1, name: "Speakers" }],
    listCategoriesWithCounts: async () => [{ id: 1, name: "Speakers", productCount: 4 }],
    createCategory: async ({ name }) => ({ category: { id: 7, name }, restored: false }),
    removeCategory: async () => {},
    createProduct: async (value) => ({ id: 15, ...value }),
    removeProduct: async () => {},
    ...overrides,
  };
  const recording = {};
  for (const [name, fn] of Object.entries(store)) {
    recording[name] = async (...args) => {
      calls.push([name, ...args]);
      return fn(...args);
    };
  }
  const app = express();
  app.use(express.json());
  app.use(fakeSession);
  app.use("/categories", createCategoryRouter({ store: recording }));
  app.use("/manager", createCatalogManagementRouter({ store: recording }));
  app.use(errorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://localhost:${server.address().port}`;
  const request = async (method, path, { body, user } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(user ? { "X-Test-User": user } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
  return { request, calls };
}

test("GET /categories is public", async (t) => {
  const { request } = await startApp(t);
  const res = await request("GET", "/categories");
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { categories: [{ id: 1, name: "Speakers" }] });
});

test("every manager route: guests 401, customers and other staff 403, nothing reaches the store", async (t) => {
  const { request, calls } = await startApp(t);
  const routes = [
    ["GET", "/manager/categories"],
    ["POST", "/manager/categories", { name: "Turntables" }],
    ["DELETE", "/manager/categories/1"],
    ["POST", "/manager/products", PRODUCT_BODY],
    ["DELETE", "/manager/products/1"],
  ];
  for (const [method, path, body] of routes) {
    assert.equal((await request(method, path, { body })).status, 401, `${method} ${path} guest`);
    for (const user of ["7:customer", "4:sales_manager", "5:support_agent"]) {
      assert.equal((await request(method, path, { body, user })).status, 403, `${method} ${path} ${user}`);
    }
  }
  assert.equal(calls.length, 0);
});

test("invalid product fields are 400 with field messages and never reach the store", async (t) => {
  const { request, calls } = await startApp(t);
  const res = await request("POST", "/manager/products", { user: PM, body: { ...PRODUCT_BODY, price: "-5", quantityInStock: -1 } });
  assert.equal(res.status, 400);
  assert.equal(res.body.error.code, "VALIDATION_ERROR");
  assert.deepEqual(Object.keys(res.body.error.fields).sort(), ["price", "quantityInStock"]);
  assert.equal(calls.length, 0);
});

test("a valid product is created with 201", async (t) => {
  const { request, calls } = await startApp(t);
  const res = await request("POST", "/manager/products", { user: PM, body: PRODUCT_BODY });
  assert.equal(res.status, 201);
  assert.equal(res.body.product.id, 15);
  assert.equal(calls[0][0], "createProduct");
  assert.equal(calls[0][1].price, "10.00");
});

test("store errors keep their status, code and details", async (t) => {
  const { request } = await startApp(t, {
    removeCategory: async () => {
      throw new CatalogError("CATEGORY_NOT_EMPTY", 409, "Remove or move the products in this category first.", { productCount: 4 });
    },
    createProduct: async () => {
      throw new CatalogError("VALIDATION_ERROR", 400, "Some fields are invalid.", { fields: { categoryId: "Choose an existing category." } });
    },
  });
  const removed = await request("DELETE", "/manager/categories/1", { user: PM });
  assert.equal(removed.status, 409);
  assert.deepEqual(removed.body.error, { code: "CATEGORY_NOT_EMPTY", message: "Remove or move the products in this category first.", productCount: 4 });
  const created = await request("POST", "/manager/products", { user: PM, body: PRODUCT_BODY });
  assert.equal(created.status, 400);
  assert.deepEqual(created.body.error.fields, { categoryId: "Choose an existing category." });
});

test("removal answers 204, and malformed IDs are 404 without a store call", async (t) => {
  const { request, calls } = await startApp(t);
  assert.equal((await request("DELETE", "/manager/products/12", { user: PM })).status, 204);
  assert.equal((await request("DELETE", "/manager/categories/3", { user: PM })).status, 204);
  assert.equal((await request("DELETE", "/manager/products/abc", { user: PM })).status, 404);
  assert.equal((await request("DELETE", "/manager/categories/0", { user: PM })).status, 404);
  assert.deepEqual(calls, [["removeProduct", 12], ["removeCategory", 3]]);
});

test("category names are validated and creation returns restored flag", async (t) => {
  const { request } = await startApp(t);
  assert.equal((await request("POST", "/manager/categories", { user: PM, body: { name: " " } })).status, 400);
  const res = await request("POST", "/manager/categories", { user: PM, body: { name: "Turntables" } });
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { category: { id: 7, name: "Turntables" }, restored: false });
});

test("unexpected store failures become a 500 without details", async (t) => {
  const { request } = await startApp(t, {
    listCategoriesWithCounts: async () => {
      throw new Error("connection lost");
    },
  });
  const original = console.error;
  console.error = () => {};
  t.after(() => {
    console.error = original;
  });
  const res = await request("GET", "/manager/categories", { user: PM });
  assert.equal(res.status, 500);
  assert.ok(!JSON.stringify(res.body).includes("connection lost"));
});
