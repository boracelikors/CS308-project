// Sales manager discounts end to end over HTTP with real sessions and MySQL (SCRUM-67).
// Demo products (db/seeds/01_catalog.js): 7 has stock 0, 9 and 11 are normal products.
// Accounts: two customers who save products, one who saves nothing, the demo product
// manager and the demo sales manager. Mail goes to a fake mailbox.
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { db, resetTestDatabase, startTestApp, registerCustomer } = require("./support");
const { DEV_PRODUCT_MANAGER, DEV_SALES_MANAGER } = require("../db/seeds/02_dev_accounts");

const CARD = { cardholderName: "Discount Tester", cardNumber: "4242424242424242", expiryMonth: 12, expiryYear: 2099, cvc: "123" };

// Fake mailbox: records messages, or fails like an SMTP server that is down
const mailbox = {
  configured: true,
  sent: [],
  mode: "ok", // "ok" | "fail"
  async send(message) {
    if (this.mode === "fail") {
      throw Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:1025"), { code: "ECONNREFUSED" });
    }
    this.sent.push(message);
  },
};
// Checkout also emails invoices; these tests only count discount emails
const discountMails = () => mailbox.sent.filter((m) => m.subject.startsWith("Price drop"));

let api;
let alice;
let bob;
let carol;
let manager; // sales manager
let pm; // product manager

const asSales = (method, path, body, who = manager) => api.request(method, path, { cookie: who.cookie, body });
const newKey = () => crypto.randomUUID();
const discount = (productIds, rate = 20, requestKey = newKey(), who = manager) =>
  asSales("POST", "/sales/discounts", { requestKey, rate, productIds }, who);
const priceOf = async (id) => db("products").where({ id }).first("price", "list_price", "discount_campaign_id");
const count = async (table, where = {}) => Number((await db(table).where(where).count({ n: "*" }))[0].n);
const notificationRows = (campaignId) =>
  db("discount_notifications").where({ campaign_id: campaignId }).orderBy(["customer_id", "product_id"]).select("customer_id", "product_id", "status");

// Emails are sent after the answer; wait until none of the campaign's rows is pending or sending
async function settled(campaignId) {
  for (let i = 0; i < 100; i += 1) {
    const busy = await db("discount_notifications").where({ campaign_id: campaignId }).whereIn("status", ["pending", "sending"]).first("id");
    if (!busy) return;
    await new Promise((r) => setTimeout(r, 30));
  }
  throw new Error("Discount emails did not finish in time.");
}

async function staffLogin(account) {
  const res = await api.request("POST", "/auth/login", { body: { email: account.email, password: account.password } });
  assert.equal(res.status, 200);
  return { id: res.body.user.id, cookie: res.cookie };
}

before(async () => {
  await resetTestDatabase();
  api = await startTestApp({ mailer: mailbox });
  alice = await registerCustomer(api, "disc-alice@example.test");
  bob = await registerCustomer(api, "disc-bob@example.test");
  carol = await registerCustomer(api, "disc-carol@example.test");
  manager = await staffLogin(DEV_SALES_MANAGER);
  pm = await staffLogin(DEV_PRODUCT_MANAGER);
  // Alice saves 11 and the zero-stock 7, Bob saves 11, Carol saves nothing
  for (const [who, id] of [[alice, 11], [alice, 7], [bob, 11]]) {
    assert.equal((await api.request("PUT", `/wishlist/items/${id}`, { cookie: who.cookie })).status, 200);
  }
});

after(async () => {
  await api?.close();
});

test("the role is enforced on the server: guests 401, customers and product managers 403", async () => {
  const before = await priceOf(11);
  const body = { requestKey: newKey(), rate: 20, productIds: [11] };
  assert.equal((await api.request("POST", "/sales/discounts", { body })).status, 401);
  assert.equal((await api.request("GET", "/sales/products")).status, 401);
  for (const who of [alice, pm]) {
    assert.equal((await asSales("POST", "/sales/discounts", body, who)).status, 403);
    assert.equal((await asSales("GET", "/sales/products", undefined, who)).status, 403);
    assert.equal((await asSales("GET", "/sales/discounts", undefined, who)).status, 403);
  }
  assert.deepEqual(await priceOf(11), before);
  assert.equal(await count("discount_campaigns"), 0);
});

test("the sales manager sees products with how many customers saved each one", async () => {
  const res = await asSales("GET", "/sales/products");
  assert.equal(res.status, 200);
  const byId = new Map(res.body.products.map((p) => [p.id, p]));
  assert.equal(byId.get(11).savedBy, 2);
  assert.equal(byId.get(7).savedBy, 1);
  assert.equal(byId.get(9).savedBy, 0);
  assert.equal(byId.get(11).discount, null);
  assert.equal(byId.get(11).listPrice, null);
});

test("invalid input changes nothing", async () => {
  for (const body of [{ requestKey: newKey(), rate: 0, productIds: [11] }, { requestKey: newKey(), rate: 91, productIds: [11] }, { requestKey: newKey(), rate: 20, productIds: [] }]) {
    const res = await asSales("POST", "/sales/discounts", body);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, "VALIDATION_ERROR");
  }
  assert.equal(await count("discount_campaigns"), 0);
});

let campaign; // 20% off 7 and 11
let regular11;

test("a discount changes the catalogue price and queues one email per customer and product", async () => {
  regular11 = (await priceOf(11)).price;
  const regular7 = (await priceOf(7)).price;
  const res = await discount([11, 7], 20);
  assert.equal(res.status, 201, JSON.stringify(res.body));
  campaign = res.body.campaign;
  assert.equal(res.body.replayed, false);
  assert.equal(campaign.ratePercent, 20);
  assert.equal(campaign.status, "active");
  assert.deepEqual(
    campaign.products.map((p) => [p.productId, p.listPrice]),
    [[7, regular7], [11, regular11]]
  );

  // Catalogue: the effective price is the price, the regular one is shown next to it
  const detail = await api.request("GET", "/products/11");
  assert.equal(detail.body.product.listPrice, regular11);
  assert.equal(detail.body.product.discountPercent, 20);
  assert.equal(detail.body.product.price, campaign.products.find((p) => p.productId === 11).discountedPrice);
  const list = await api.request("GET", "/products?pageSize=50");
  const card = list.body.find((p) => p.id === 11);
  assert.equal(card.price, detail.body.product.price);
  assert.equal(card.listPrice, regular11);
  assert.equal(list.body.find((p) => p.id === 1).listPrice, null);
  // The wishlist shows the current (discounted) price too
  const saved = await api.request("GET", "/wishlist", { cookie: bob.cookie });
  assert.equal(saved.body.wishlist.items[0].price, detail.body.product.price);

  // Outbox: Alice x 7, Alice x 11, Bob x 11. Carol and the staff accounts get nothing.
  assert.deepEqual(
    (await notificationRows(campaign.id)).map((r) => [r.customer_id, r.product_id]),
    [[alice.id, 7], [alice.id, 11], [bob.id, 11]]
  );
  await settled(campaign.id);
  const mails = discountMails();
  assert.equal(mails.length, 3);
  assert.deepEqual(mails.map((m) => m.to).sort(), [alice.email, alice.email, bob.email].sort());
  const bobMail = mails.find((m) => m.to === bob.email);
  assert.match(bobMail.subject, /20% off/);
  assert.match(bobMail.text, /Was: .+ TRY/);
  assert.match(bobMail.text, /Now: .+ TRY \(20% off\)/);
  assert.match(bobMail.text, /\/products\/11/);
  assert.equal(await count("discount_notifications", { campaign_id: campaign.id, status: "sent" }), 3);
});

test("a repeated request returns the same campaign and queues and sends nothing new", async () => {
  const requestKey = newKey();
  const first = await discount([9], 10, requestKey);
  assert.equal(first.status, 201);
  const campaignsBefore = await count("discount_campaigns");
  const mailsBefore = discountMails().length;
  const again = await discount([9], 10, requestKey);
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  assert.equal(again.body.campaign.id, first.body.campaign.id);
  assert.equal(await count("discount_campaigns"), campaignsBefore);

  // The first campaign's request repeated after its emails went out
  const repeat = await asSales("POST", "/sales/discounts", { requestKey: newKey(), rate: 20, productIds: [11, 7] });
  assert.equal(repeat.status, 409); // a new key is a new request: 11 and 7 are already discounted
  assert.equal(await count("discount_notifications", { campaign_id: campaign.id }), 3);
  assert.equal(discountMails().length, mailsBefore);
});

test("the same request sent twice at the same moment creates one campaign", async () => {
  await api.request("PUT", "/wishlist/items/2", { cookie: carol.cookie });
  const requestKey = newKey();
  const campaignsBefore = await count("discount_campaigns");
  const results = await Promise.all([discount([2], 15, requestKey), discount([2], 15, requestKey)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 201]);
  assert.equal(results[0].body.campaign.id, results[1].body.campaign.id);
  assert.equal(await count("discount_campaigns"), campaignsBefore + 1);
  const id = results[0].body.campaign.id;
  assert.equal(await count("discount_notifications", { campaign_id: id }), 1);
  await settled(id);
  assert.equal(discountMails().filter((m) => m.to === carol.email).length, 1);
});

test("a request key reused for a different discount is refused", async () => {
  const requestKey = newKey();
  assert.equal((await discount([3], 10, requestKey)).status, 201);
  const res = await discount([3], 30, requestKey);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "REQUEST_KEY_REUSED");
});

test("a product that already has a discount is refused and nothing is saved", async () => {
  const before = await count("discount_campaigns");
  const price4 = await priceOf(4);
  const res = await discount([4, 11], 50);
  assert.equal(res.status, 409);
  assert.equal(res.body.error.code, "ALREADY_DISCOUNTED");
  assert.deepEqual(res.body.error.productIds, [11]);
  assert.equal(await count("discount_campaigns"), before); // the campaign row was rolled back
  assert.deepEqual(await priceOf(4), price4); // product 4 was not changed either
});

test("unknown and removed-from-sale products are refused and nothing is saved", async () => {
  const before = await count("discount_campaigns");
  await db("products").where({ id: 12 }).update({ is_active: false });
  try {
    const res = await discount([5, 12, 999999], 10);
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, "PRODUCT_NOT_FOUND");
    assert.deepEqual(res.body.error.productIds, [12, 999999]);
    assert.equal(await count("discount_campaigns"), before);
    assert.equal((await priceOf(5)).list_price, null);
  } finally {
    await db("products").where({ id: 12 }).update({ is_active: true });
  }
});

test("orders keep the price that was paid after the discount ends", async () => {
  const discounted = (await priceOf(11)).price;
  // Alice buys product 11 during the discount
  const add = await api.request("POST", "/cart/items", { cookie: alice.cookie, body: { productId: 11, quantity: 2 } });
  assert.equal(add.status, 200, JSON.stringify(add.body));
  const checkout = await api.request("POST", "/checkout", {
    cookie: alice.cookie,
    body: { requestKey: newKey(), expectedTotal: add.body.cart.subtotal, payment: CARD },
  });
  assert.equal(checkout.status, 201, JSON.stringify(checkout.body));
  const orderId = checkout.body.order.id;
  const paidTotal = checkout.body.order.total;

  // The sales manager ends the campaign: the regular price comes back
  const ended = await asSales("POST", `/sales/discounts/${campaign.id}/end`);
  assert.equal(ended.status, 200);
  assert.equal(ended.body.campaign.status, "ended");
  assert.ok(ended.body.campaign.endedAt);
  assert.deepEqual(await priceOf(11), { price: regular11, list_price: null, discount_campaign_id: null });
  const detail = await api.request("GET", "/products/11");
  assert.equal(detail.body.product.price, regular11);
  assert.equal(detail.body.product.listPrice, null);
  assert.equal(detail.body.product.discountPercent, null);

  // The order and its invoice still show the discounted purchase price
  const order = await api.request("GET", `/orders/${orderId}`, { cookie: alice.cookie });
  assert.equal(order.body.order.items[0].unitPrice, discounted);
  assert.equal(order.body.order.total, paidTotal);
  const invoice = await api.request("GET", `/orders/${orderId}/invoice`, { cookie: alice.cookie });
  assert.equal(invoice.body.invoice.items[0].unitPrice, discounted);
  assert.equal(invoice.body.invoice.total, paidTotal);

  // Ending twice is not an error; the campaign history keeps both prices
  assert.equal((await asSales("POST", `/sales/discounts/${campaign.id}/end`)).status, 200);
  const history = await db("discount_campaign_items").where({ campaign_id: campaign.id, product_id: 11 }).first();
  assert.deepEqual([history.list_price, history.discounted_price], [regular11, discounted]);
  // Product 11 can be discounted again by a new campaign
  const again = await discount([11], 5);
  assert.equal(again.status, 201);
});

test("a failed email is kept and can be retried once; an ended campaign sends nothing", async () => {
  await api.request("PUT", "/wishlist/items/6", { cookie: bob.cookie });
  mailbox.mode = "fail";
  let res;
  try {
    res = await discount([6], 25);
    assert.equal(res.status, 201);
    await settled(res.body.campaign.id);
  } finally {
    mailbox.mode = "ok";
  }
  const id = res.body.campaign.id;
  const [row] = await db("discount_notifications").where({ campaign_id: id });
  assert.equal(row.status, "failed");
  assert.equal(row.last_error, "ECONNREFUSED");
  assert.equal(row.attempts, 1);

  const before = discountMails().length;
  const retry = await asSales("POST", `/sales/discounts/${id}/notifications/send`);
  assert.equal(retry.status, 200);
  assert.equal(retry.body.campaign.notifications.sent, 1);
  assert.equal(discountMails().length, before + 1);
  // Retrying again never sends a second copy
  await asSales("POST", `/sales/discounts/${id}/notifications/send`);
  assert.equal(discountMails().length, before + 1);

  // A failed email of a campaign that has ended is not sent any more
  await api.request("PUT", "/wishlist/items/10", { cookie: bob.cookie });
  mailbox.mode = "fail";
  let second;
  try {
    second = await discount([10], 25);
    await settled(second.body.campaign.id);
  } finally {
    mailbox.mode = "ok";
  }
  await asSales("POST", `/sales/discounts/${second.body.campaign.id}/end`);
  const late = await asSales("POST", `/sales/discounts/${second.body.campaign.id}/notifications/send`);
  assert.equal(late.status, 200);
  assert.equal(late.body.campaign.notifications.sent, 0);
  assert.equal(discountMails().length, before + 1);
});

test("the campaign list shows recent campaigns with their email counts", async () => {
  const res = await asSales("GET", "/sales/discounts");
  assert.equal(res.status, 200);
  const first = res.body.campaigns.find((c) => c.id === campaign.id);
  assert.equal(first.status, "ended");
  assert.deepEqual(first.notifications, { pending: 0, sending: 0, sent: 3, failed: 0, total: 3 });
  assert.ok(res.body.campaigns[0].id > res.body.campaigns.at(-1).id); // newest first
});

test("the database refuses inconsistent discount rows", async () => {
  await assert.rejects(db("products").where({ id: 1 }).update({ list_price: "1.00" }), { code: "ER_CHECK_CONSTRAINT_VIOLATED" });
  await assert.rejects(
    db("discount_notifications").insert({ campaign_id: campaign.id, customer_id: alice.id, product_id: 11 }),
    { code: "ER_DUP_ENTRY" }
  );
});
