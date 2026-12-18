// Database work for sales manager discounts (SCRUM-67).
//
// Applying a discount is one transaction:
//   1. insert the campaign row (its UNIQUE (created_by, request_key) makes a repeated
//      request wait for the first one and then fail with ER_DUP_ENTRY -> replay);
//   2. lock the chosen products (SELECT ... FOR UPDATE) and check that every one is on
//      sale and not already discounted;
//   3. record list and discounted prices in discount_campaign_items and set
//      products.price to the discounted price (products.list_price keeps the regular one);
//   4. write one outbox row per campaign, customer and product for every customer who
//      saved the product (wishlistRecipients from SCRUM-65).
// If any step fails, nothing is saved: no price change and no queued email.
// Emails are sent after commit by discountNotifications.js.
const { requestHash, discountedPrice } = require("./discountRules");
const { wishlistRecipients } = require("../wishlist/wishlistStore");

const RECENT_CAMPAIGNS = 20;

class DiscountError extends Error {
  constructor(code, status, message, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

// Products a sales manager can discount, with the number of customers who saved each one
async function listSalesProducts(db) {
  const savedBy = db("wishlist_items as w")
    .join("users as u", "u.id", "w.customer_id")
    .where("u.role", "customer")
    .andWhere("w.product_id", db.ref("p.id"))
    .count("*")
    .as("saved_by");
  const rows = await db("products as p")
    .join("categories as c", "c.id", "p.category_id")
    .leftJoin("discount_campaigns as dc", "dc.id", "p.discount_campaign_id")
    .where({ "p.is_active": true, "c.is_active": true })
    .orderBy("p.id")
    .select(
      "p.id",
      "p.name",
      "c.name as category",
      "p.price",
      "p.list_price",
      "p.currency",
      "p.quantity_in_stock",
      "p.discount_campaign_id",
      "dc.rate_percent",
      savedBy
    );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    category: r.category,
    price: r.price, // what customers pay now
    listPrice: r.list_price, // regular price while discounted, otherwise null
    currency: r.currency,
    quantityInStock: r.quantity_in_stock,
    discount: r.discount_campaign_id ? { campaignId: r.discount_campaign_id, ratePercent: r.rate_percent } : null,
    savedBy: Number(r.saved_by),
  }));
}

// One campaign with its products and how many emails are in each state
async function campaignView(db, id) {
  const campaign = await db("discount_campaigns").where({ id }).first();
  if (!campaign) return null;
  const products = await db("discount_campaign_items as i")
    .join("products as p", "p.id", "i.product_id")
    .where("i.campaign_id", id)
    .orderBy("i.product_id")
    .select("i.product_id as productId", "p.name", "i.list_price as listPrice", "i.discounted_price as discountedPrice");
  const counts = await db("discount_notifications")
    .where({ campaign_id: id })
    .groupBy("status")
    .select("status")
    .count({ n: "*" });
  const notifications = { pending: 0, sending: 0, sent: 0, failed: 0, total: 0 };
  for (const row of counts) {
    notifications[row.status] = Number(row.n);
    notifications.total += Number(row.n);
  }
  return {
    id: campaign.id,
    ratePercent: campaign.rate_percent,
    status: campaign.status,
    createdAt: campaign.created_at,
    endedAt: campaign.ended_at,
    products,
    notifications,
  };
}

async function listCampaigns(db) {
  const ids = await db("discount_campaigns").orderBy("id", "desc").limit(RECENT_CAMPAIGNS).pluck("id");
  return Promise.all(ids.map((id) => campaignView(db, id)));
}

const isRequestKeyClash = (err) => err?.code === "ER_DUP_ENTRY" && /uq_discount_campaigns_request/.test(err.sqlMessage ?? "");

// The campaign an earlier request with this key created, or null.
// A key reused for a different discount is refused instead of being replayed.
async function findReplay(db, managerId, value, hash) {
  const existing = await db("discount_campaigns")
    .where({ created_by: managerId, request_key: value.requestKey })
    .first("id", "request_hash");
  if (!existing) return null;
  if (existing.request_hash !== hash) {
    throw new DiscountError(
      "REQUEST_KEY_REUSED",
      409,
      "This request key was already used for a different discount. Reload the page and try again."
    );
  }
  return existing.id;
}

// value: the output of validateDiscountRequest. Returns { campaign, replayed }.
async function createCampaign(db, managerId, value) {
  const hash = requestHash(value);
  const earlier = await findReplay(db, managerId, value, hash);
  if (earlier) return { campaign: await campaignView(db, earlier), replayed: true };

  let id;
  try {
    id = await db.transaction(async (trx) => {
      const [campaignId] = await trx("discount_campaigns").insert({
        created_by: managerId,
        rate_percent: value.rate,
        request_key: value.requestKey,
        request_hash: hash,
      });

      const products = await trx("products as p")
        .join("categories as c", "c.id", "p.category_id")
        .whereIn("p.id", value.productIds)
        .andWhere({ "p.is_active": true, "c.is_active": true })
        .forUpdate()
        .select("p.id", "p.name", "p.price", "p.discount_campaign_id");

      const found = new Set(products.map((p) => p.id));
      const missing = value.productIds.filter((pid) => !found.has(pid));
      if (missing.length > 0) {
        throw new DiscountError("PRODUCT_NOT_FOUND", 404, "Some products are not on sale any more.", { productIds: missing });
      }
      const discounted = products.filter((p) => p.discount_campaign_id !== null).map((p) => p.id);
      if (discounted.length > 0) {
        throw new DiscountError(
          "ALREADY_DISCOUNTED",
          409,
          "Some products already have a discount. End that discount first.",
          { productIds: discounted }
        );
      }
      const items = products.map((p) => ({
        campaign_id: campaignId,
        product_id: p.id,
        list_price: p.price,
        discounted_price: discountedPrice(p.price, value.rate),
      }));
      const tooSmall = items.filter((it) => it.discounted_price === null).map((it) => it.product_id);
      if (tooSmall.length > 0) {
        throw new DiscountError("DISCOUNT_TOO_SMALL", 409, "This discount would not lower the price.", { productIds: tooSmall });
      }

      await trx("discount_campaign_items").insert(items);
      for (const it of items) {
        await trx("products")
          .where({ id: it.product_id })
          .update({ list_price: it.list_price, price: it.discounted_price, discount_campaign_id: campaignId });
      }

      // Outbox: one row per campaign, customer and product, in the same transaction
      const notifications = [];
      for (const it of items) {
        for (const r of await wishlistRecipients(trx, it.product_id)) {
          notifications.push({ campaign_id: campaignId, customer_id: r.customerId, product_id: it.product_id });
        }
      }
      if (notifications.length > 0) {
        await trx("discount_notifications")
          .insert(notifications)
          .onConflict(["campaign_id", "customer_id", "product_id"])
          .ignore();
      }
      return campaignId;
    });
  } catch (err) {
    // The same request arrived twice at the same moment: the second one waited for the
    // first on the unique key and now answers with the first one's campaign
    if (!isRequestKeyClash(err)) throw err;
    const replay = await findReplay(db, managerId, value, hash);
    if (!replay) throw err;
    return { campaign: await campaignView(db, replay), replayed: true };
  }
  return { campaign: await campaignView(db, id), replayed: false };
}

// Ends a campaign: every product it still discounts goes back to its regular price.
// Orders and invoices keep the price that was paid. Ending twice is not an error.
async function endCampaign(db, id) {
  await db.transaction(async (trx) => {
    const campaign = await trx("discount_campaigns").where({ id }).forUpdate().first("id", "status");
    if (!campaign) throw new DiscountError("CAMPAIGN_NOT_FOUND", 404, "Discount not found.");
    if (campaign.status === "ended") return;
    // MySQL runs SET assignments left to right: price takes list_price before it is cleared
    await trx("products")
      .where({ discount_campaign_id: id })
      .update({ price: trx.ref("list_price"), list_price: null, discount_campaign_id: null });
    await trx("discount_campaigns").where({ id }).update({ status: "ended", ended_at: trx.fn.now() });
  });
  return campaignView(db, id);
}

module.exports = { DiscountError, listSalesProducts, listCampaigns, campaignView, createCampaign, endCampaign };
