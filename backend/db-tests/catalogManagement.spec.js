// Product-manager catalogue management end to end over HTTP with MySQL.
// Contract: docs/sprint-4-catalogue-management.md. Run with: npm run test:db
const { before, after, test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { db, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER } = require("../db/seeds/02_dev_accounts");
const { hashPassword } = require("../auth/password");

let api;
let manager;
let customer;
let salesManager;

const PAYMENT = { cardholderName: "Catalogue Tester", cardNumber: "4242424242424242", expiryMonth: 12, expiryYear: 2099, cvc: "123" };

const newProduct = (overrides = {}) => ({
  categoryId: 1,
  name: "Compact Studio Monitor",
  model: "DB-CSM5",
  serialNumber: `DEMO-SPK-${randomUUID().slice(0, 8)}`,
  description: "Two-way near-field monitor with balanced inputs.",
  quantityInStock: 5,
  price: "12499.90",
  warrantyStatus: "2 years",
  distributor: "Anadolu Audio Distribution (fictional demo)",
  image: "speaker.jpg",
  ...overrides,
});

const as = (cookie) => ({
  get: (path) => api.request("GET", path, { cookie }),
  post: (path, body) => api.request("POST", path, { cookie, body }),
  del: (path) => api.request("DELETE", path, { cookie }),
  patch: (path, body) => api.request("PATCH", path, { cookie, body }),
});

async function buy(cookie, productId) {
  const add = await api.request("POST", "/cart/items", { cookie, body: { productId, quantity: 1 } });
  assert.equal(add.status, 200);
  const res = await api.request("POST", "/checkout", {
    cookie,
    body: { requestKey: randomUUID(), expectedTotal: add.body.cart.subtotal, payment: PAYMENT },
  });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.order.id;
}

before(async () => {
  await resetTestDatabase();
  api = await startTestApp();
  manager = as((await api.request("POST", "/auth/login", { body: DEV_PRODUCT_MANAGER })).cookie);
  const buyer = await registerCustomer(api, "catalogue-buyer@example.test");
  customer = as(buyer.cookie);
  await db("users").insert({
    name: "Demo Sales Manager",
    email: "sales.catalogue@example.test",
    password_hash: await hashPassword("secret123"),
    role: "sales_manager",
  });
  const sm = await api.request("POST", "/auth/login", { body: { email: "sales.catalogue@example.test", password: "secret123" } });
  salesManager = as(sm.cookie);
});

after(async () => {
  await api?.close();
});

test("only product managers may create or remove; others change nothing", async () => {
  const productsBefore = await db("products").count({ n: "id" }).first();
  for (const [who, status] of [[as(null), 401], [customer, 403], [salesManager, 403]]) {
    assert.equal((await who.post("/manager/products", newProduct())).status, status);
    assert.equal((await who.del("/manager/products/1")).status, status);
    assert.equal((await who.post("/manager/categories", { name: "Turntables" })).status, status);
    assert.equal((await who.del("/manager/categories/6")).status, status);
    assert.equal((await who.get("/manager/categories")).status, status);
  }
  assert.deepEqual(await db("products").count({ n: "id" }).first(), productsBefore);
  assert.equal((await as(null).get("/products/1")).status, 200);
});

test("invalid fields are rejected with field messages and nothing is saved", async () => {
  const res = await manager.post("/manager/products", newProduct({ name: "", price: "-1", quantityInStock: 2.5, image: "../x.jpg" }));
  assert.equal(res.status, 400);
  assert.deepEqual(Object.keys(res.body.error.fields).sort(), ["image", "name", "price", "quantityInStock"]);

  const unknownCategory = await manager.post("/manager/products", newProduct({ categoryId: 9999 }));
  assert.equal(unknownCategory.status, 400);
  assert.ok(unknownCategory.body.error.fields.categoryId);

  const duplicateSerial = await manager.post("/manager/products", newProduct({ serialNumber: "DEMO-SPK-0001" }));
  assert.equal(duplicateSerial.status, 409);
  assert.equal(duplicateSerial.body.error.code, "SERIAL_NUMBER_TAKEN");
  assert.equal(await db("products").where({ name: "Compact Studio Monitor" }).count({ n: "id" }).first().then((r) => Number(r.n)), 0);
});

test("a created product is immediately visible in the catalogue with every R9 field", async () => {
  const res = await manager.post("/manager/products", newProduct({ name: "Visible Monitor", price: 7999.5 }));
  assert.equal(res.status, 201);
  const { product } = res.body;
  assert.equal(product.price, "7999.50");
  assert.equal(product.category, "Speakers");

  const detail = await as(null).get(`/products/${product.id}`);
  assert.equal(detail.status, 200);
  for (const field of ["id", "name", "model", "serialNumber", "description", "quantityInStock", "price", "warrantyStatus", "distributor"]) {
    assert.ok(detail.body.product[field] !== undefined && detail.body.product[field] !== null, field);
  }
  const search = await as(null).get("/products?search=Visible%20Monitor");
  assert.deepEqual(search.body.map((p) => p.id), [product.id]);

  // The existing stock API works on the new product unchanged
  const stock = await manager.patch(`/manager/products/${product.id}/stock`, { quantity: 9, expectedQuantity: 5 });
  assert.deepEqual(stock.body, { id: product.id, quantityInStock: 9 });
});

test("removing a product hides it from shoppers but keeps order history intact", async () => {
  const { body } = await manager.post("/manager/products", newProduct({ name: "Soon Removed Monitor" }));
  const id = body.product.id;
  const buyer = await registerCustomer(api, "remove-buyer@example.test");
  const orderId = await buy(buyer.cookie, id);
  const later = await registerCustomer(api, "remove-cart@example.test");
  await api.request("POST", "/cart/items", { cookie: later.cookie, body: { productId: id, quantity: 1 } });

  assert.equal((await manager.del(`/manager/products/${id}`)).status, 204);

  // Hidden from shoppers
  assert.equal((await as(null).get(`/products/${id}`)).status, 404);
  const list = await as(null).get("/products?search=Soon%20Removed");
  assert.deepEqual(list.body, []);

  // Still in the database for history; order detail keeps its own snapshot
  const row = await db("products").where({ id }).first("is_active");
  assert.equal(row.is_active, 0);
  const deliveries = await manager.get("/deliveries");
  assert.ok(deliveries.body.deliveries.some((d) => d.orderId === orderId && d.productName === "Soon Removed Monitor"));
  const order = await api.request("GET", `/orders/${orderId}`, { cookie: buyer.cookie });
  assert.equal(order.status, 200);
  assert.equal(order.body.order.items[0].productName, "Soon Removed Monitor");

  // A cart that still holds it shows the problem and checkout refuses it
  const cart = await api.request("GET", "/cart", { cookie: later.cookie });
  assert.equal(cart.body.cart.items[0].problem, "UNAVAILABLE");
  const checkout = await api.request("POST", "/checkout", {
    cookie: later.cookie,
    body: { requestKey: randomUUID(), expectedTotal: cart.body.cart.subtotal, payment: PAYMENT },
  });
  assert.equal(checkout.status, 409);

  // Removed products cannot be removed again, re-stocked or added to carts
  assert.equal((await manager.del(`/manager/products/${id}`)).status, 404);
  assert.equal((await manager.patch(`/manager/products/${id}/stock`, { quantity: 1, expectedQuantity: 4 })).status, 404);
  assert.notEqual((await api.request("POST", "/cart/items", { cookie: later.cookie, body: { productId: id, quantity: 1 } })).status, 200);

  // Its serial number stays reserved
  const reuse = await manager.post("/manager/products", newProduct({ serialNumber: body.product.serialNumber }));
  assert.equal(reuse.status, 409);
});

test("categories: create, list publicly, refuse removal while products are on sale, then remove", async () => {
  const created = await manager.post("/manager/categories", { name: "  Turntables " });
  assert.equal(created.status, 201);
  assert.deepEqual(created.body, { category: { id: created.body.category.id, name: "Turntables" }, restored: false });
  const categoryId = created.body.category.id;

  assert.equal((await manager.post("/manager/categories", { name: "Turntables" })).status, 409);
  const publicList = await as(null).get("/categories");
  assert.ok(publicList.body.categories.some((c) => c.id === categoryId && c.name === "Turntables"));

  const { body } = await manager.post("/manager/products", newProduct({ categoryId, name: "Belt-Drive Turntable" }));
  const counts = await manager.get("/manager/categories");
  assert.equal(counts.body.categories.find((c) => c.id === categoryId).productCount, 1);

  const blocked = await manager.del(`/manager/categories/${categoryId}`);
  assert.equal(blocked.status, 409);
  assert.deepEqual(blocked.body.error, {
    code: "CATEGORY_NOT_EMPTY",
    message: "Remove or move the products in this category first.",
    productCount: 1,
  });

  assert.equal((await manager.del(`/manager/products/${body.product.id}`)).status, 204);
  assert.equal((await manager.del(`/manager/categories/${categoryId}`)).status, 204);

  // Gone from the filter list and from the catalogue filter; a second removal is 404
  const after = await as(null).get("/categories");
  assert.ok(!after.body.categories.some((c) => c.id === categoryId));
  assert.deepEqual((await as(null).get(`/products?categoryId=${categoryId}`)).body, []);
  assert.equal((await manager.del(`/manager/categories/${categoryId}`)).status, 404);
  const into = await manager.post("/manager/products", newProduct({ categoryId }));
  assert.equal(into.status, 400);

  // Creating the same name again brings the category back with its old ID
  const restored = await manager.post("/manager/categories", { name: "Turntables" });
  assert.equal(restored.status, 201);
  assert.deepEqual(restored.body, { category: { id: categoryId, name: "Turntables" }, restored: true });
});

test("seeded categories with products cannot be removed", async () => {
  const res = await manager.del("/manager/categories/1");
  assert.equal(res.status, 409);
  assert.ok(res.body.error.productCount > 0);
  assert.equal((await as(null).get("/products?categoryId=1")).status, 200);
});

test("a category cannot be removed while a product is being added to it", async () => {
  const { body } = await manager.post("/manager/categories", { name: "Race Category" });
  const categoryId = body.category.id;
  const [added, removed] = await Promise.all([
    manager.post("/manager/products", newProduct({ categoryId, name: "Race Product" })),
    manager.del(`/manager/categories/${categoryId}`),
  ]);
  // Either the product was added first (removal refused) or the category was removed first (add refused)
  const outcomes = [added.status, removed.status].sort().join(",");
  assert.ok(["201,409", "204,400"].includes(outcomes), outcomes);
  const active = await db("products as p")
    .join("categories as c", "c.id", "p.category_id")
    .where({ "p.is_active": true, "c.is_active": false })
    .count({ n: "p.id" })
    .first();
  assert.equal(Number(active.n), 0, "no product on sale may sit in a removed category");
});
