// Wishlist over HTTP with real login sessions and MySQL (SCRUM-65).
// Demo products (db/seeds/01_catalog.js): 7 has stock 0, 11 is a normal product.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { db, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER } = require("../db/seeds/02_dev_accounts");
const { wishlistRecipients } = require("../wishlist/wishlistStore");

let api;
let alice;
let bob;

const list = (who) => api.request("GET", "/wishlist", { cookie: who.cookie });
const save = (who, id) => api.request("PUT", `/wishlist/items/${id}`, { cookie: who.cookie });
const remove = (who, id) => api.request("DELETE", `/wishlist/items/${id}`, { cookie: who.cookie });
const ids = (res) => res.body.wishlist.items.map((i) => i.productId);

before(async () => {
  await resetTestDatabase();
  api = await startTestApp();
  alice = await registerCustomer(api, "wish-alice@example.test");
  bob = await registerCustomer(api, "wish-bob@example.test");
});

after(async () => {
  await api?.close();
});

test("the migration enforces one row per customer and product", async () => {
  await db("wishlist_items").insert({ customer_id: alice.id, product_id: 1 });
  await assert.rejects(db("wishlist_items").insert({ customer_id: alice.id, product_id: 1 }), {
    code: "ER_DUP_ENTRY",
  });
  await db("wishlist_items").where({ customer_id: alice.id }).del();
});

test("guests get 401 and staff get 403", async () => {
  assert.equal((await api.request("GET", "/wishlist")).status, 401);
  assert.equal((await api.request("PUT", "/wishlist/items/11")).status, 401);
  const login = await api.request("POST", "/auth/login", { body: DEV_PRODUCT_MANAGER });
  assert.equal(login.status, 200);
  assert.equal((await api.request("GET", "/wishlist", { cookie: login.cookie })).status, 403);
});

test("a new customer has an empty wishlist", async () => {
  const res = await list(alice);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { wishlist: { items: [] } });
});

test("saving returns the item with the current catalogue price; saving again adds nothing", async () => {
  let res = await save(alice, 11);
  assert.equal(res.status, 200);
  const [item] = res.body.wishlist.items;
  const product = await db("products").where({ id: 11 }).first("price", "name");
  assert.equal(item.productId, 11);
  assert.equal(item.name, product.name);
  assert.equal(item.price, product.price);
  assert.equal(item.available, true);
  assert.equal(item.inStock, true);

  res = await save(alice, 11);
  assert.equal(res.status, 200);
  assert.deepEqual(ids(res), [11]);
  const [{ count }] = await db("wishlist_items").where({ customer_id: alice.id }).count({ count: "*" });
  assert.equal(Number(count), 1);
});

test("two saves of the same product at the same moment give one row", async () => {
  const results = await Promise.all([save(alice, 9), save(alice, 9)]);
  assert.deepEqual(results.map((r) => r.status), [200, 200]);
  const [{ count }] = await db("wishlist_items").where({ customer_id: alice.id, product_id: 9 }).count({ count: "*" });
  assert.equal(Number(count), 1);
});

test("an out-of-stock product can be saved and is marked as not in stock", async () => {
  const res = await save(alice, 7);
  assert.equal(res.status, 200);
  const item = res.body.wishlist.items.find((i) => i.productId === 7);
  assert.equal(item.available, true);
  assert.equal(item.inStock, false);
  assert.equal(item.quantityInStock, 0);
});

test("unknown and removed-from-sale products cannot be saved", async () => {
  assert.equal((await save(alice, 999999)).status, 404);
  assert.equal((await save(alice, "abc")).status, 404);
  await db("products").where({ id: 12 }).update({ is_active: false });
  try {
    const res = await save(alice, 12);
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, "PRODUCT_NOT_FOUND");
  } finally {
    await db("products").where({ id: 12 }).update({ is_active: true });
  }
});

test("a product taken off sale after saving stays listed as unavailable and can be removed", async () => {
  await save(bob, 10);
  await db("products").where({ id: 10 }).update({ is_active: false });
  try {
    let res = await list(bob);
    const item = res.body.wishlist.items.find((i) => i.productId === 10);
    assert.equal(item.available, false);
    assert.equal(item.inStock, false);
    res = await remove(bob, 10);
    assert.equal(res.status, 200);
    assert.deepEqual(ids(res), []);
  } finally {
    await db("products").where({ id: 10 }).update({ is_active: true });
  }
});

test("removing is safe to repeat and never touches another customer's wishlist", async () => {
  await save(bob, 11);
  let res = await remove(alice, 11);
  assert.equal(res.status, 200);
  assert.ok(!ids(res).includes(11));
  res = await remove(alice, 11);
  assert.equal(res.status, 200);
  assert.deepEqual(ids(await list(bob)), [11]);
});

test("customers only ever see their own wishlist", async () => {
  const aliceIds = ids(await list(alice));
  const bobIds = ids(await list(bob));
  assert.ok(!aliceIds.includes(11));
  assert.deepEqual(bobIds, [11]);
});

test("the wishlist is kept after logout and signing in again", async () => {
  await save(bob, 1);
  assert.equal((await api.request("POST", "/auth/logout", { cookie: bob.cookie })).status, 204);
  assert.equal((await list(bob)).status, 401);
  const login = await api.request("POST", "/auth/login", {
    body: { email: bob.email, password: "secret123" },
  });
  bob = { ...bob, cookie: login.cookie };
  assert.deepEqual(ids(await list(bob)).sort((a, b) => a - b), [1, 11]);
});

test("newest saved items come first", async () => {
  await db("wishlist_items").where({ customer_id: bob.id, product_id: 11 }).update({ created_at: new Date("2026-01-01") });
  assert.deepEqual(ids(await list(bob)), [1, 11]);
});

test("saving never changes stock or price", async () => {
  const beforeSave = await db("products").where({ id: 2 }).first("price", "quantity_in_stock");
  await save(alice, 2);
  assert.deepEqual(await db("products").where({ id: 2 }).first("price", "quantity_in_stock"), beforeSave);
});

test("wishlistRecipients lists customers who saved an active product, for the discount flow", async () => {
  await save(alice, 1);
  const recipients = await wishlistRecipients(db, 1);
  assert.deepEqual(recipients.map((r) => r.email).sort(), ["wish-alice@example.test", "wish-bob@example.test"]);
  await db("products").where({ id: 1 }).update({ is_active: false });
  try {
    assert.deepEqual(await wishlistRecipients(db, 1), []);
  } finally {
    await db("products").where({ id: 1 }).update({ is_active: true });
  }
});
