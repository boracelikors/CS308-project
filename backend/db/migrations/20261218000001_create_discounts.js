// SCRUM-67: sales manager discounts and wishlist price-drop emails (R11).
//
// products.price stays the price customers pay today, so the catalogue, sorting, the
// cart and checkout use the discounted price without any change. While a discount is
// active, products.list_price keeps the regular price and products.discount_campaign_id
// points to the campaign. Ending the campaign copies list_price back into price.
// Orders and invoices never change: order_items.unit_price is the purchase-time price.
//
// discount_notifications is an outbox: one row per campaign, customer and product,
// written in the same transaction as the discount. Emails are sent after commit.

const CAMPAIGN_STATUSES = ["active", "ended"];
const NOTIFICATION_STATUSES = ["pending", "sending", "sent", "failed"];

exports.up = async function (knex) {
  await knex.schema.createTable("discount_campaigns", (t) => {
    t.increments("id").primary();
    t.integer("created_by").unsigned().notNullable();
    // Whole percent taken off the regular price (1-90)
    t.integer("rate_percent").unsigned().notNullable();
    t.enu("status", CAMPAIGN_STATUSES).notNullable().defaultTo("active");
    // Repeated request protection: the same manager and key always mean the same campaign
    t.string("request_key", 64).notNullable();
    t.string("request_hash", 64).notNullable(); // SHA-256 of { rate, productIds }
    t.dateTime("created_at").notNullable().defaultTo(knex.fn.now());
    t.dateTime("ended_at").nullable();

    t.foreign("created_by", "fk_discount_campaigns_user").references("users.id").onDelete("RESTRICT");
    t.unique(["created_by", "request_key"], { indexName: "uq_discount_campaigns_request" });
  });
  await knex.raw(`
    ALTER TABLE discount_campaigns
      ADD CONSTRAINT chk_discount_rate CHECK (rate_percent BETWEEN 1 AND 90),
      ADD CONSTRAINT chk_discount_ended_at CHECK ((status = 'ended') = (ended_at IS NOT NULL))
  `);

  // What each campaign did to each product; never updated after it is written
  await knex.schema.createTable("discount_campaign_items", (t) => {
    t.integer("campaign_id").unsigned().notNullable();
    t.integer("product_id").unsigned().notNullable();
    t.decimal("list_price", 12, 2).notNullable();
    t.decimal("discounted_price", 12, 2).notNullable();
    t.primary(["campaign_id", "product_id"]);
    t.foreign("campaign_id", "fk_discount_items_campaign").references("discount_campaigns.id").onDelete("RESTRICT");
    t.foreign("product_id", "fk_discount_items_product").references("products.id").onDelete("RESTRICT");
  });
  await knex.raw(`
    ALTER TABLE discount_campaign_items
      ADD CONSTRAINT chk_discount_items_price CHECK (discounted_price >= 0 AND discounted_price < list_price)
  `);

  await knex.schema.alterTable("products", (t) => {
    // Regular price while a discount is active, otherwise NULL
    t.decimal("list_price", 12, 2).nullable();
    t.integer("discount_campaign_id").unsigned().nullable();
    t.foreign("discount_campaign_id", "fk_products_discount_campaign")
      .references("discount_campaigns.id")
      .onDelete("RESTRICT");
  });
  await knex.raw(`
    ALTER TABLE products
      ADD CONSTRAINT chk_products_discount CHECK (
        (list_price IS NULL AND discount_campaign_id IS NULL)
        OR (list_price IS NOT NULL AND discount_campaign_id IS NOT NULL AND price < list_price)
      )
  `);

  await knex.schema.createTable("discount_notifications", (t) => {
    t.increments("id").primary();
    t.integer("campaign_id").unsigned().notNullable();
    t.integer("customer_id").unsigned().notNullable();
    t.integer("product_id").unsigned().notNullable();
    t.enu("status", NOTIFICATION_STATUSES).notNullable().defaultTo("pending");
    t.integer("attempts").unsigned().notNullable().defaultTo(0);
    t.dateTime("last_attempt_at").nullable();
    t.dateTime("sent_at").nullable();
    t.string("last_error", 64).nullable(); // an error code only, never message text
    t.dateTime("created_at").notNullable().defaultTo(knex.fn.now());

    // One notification per campaign, customer and product
    t.unique(["campaign_id", "customer_id", "product_id"], { indexName: "uq_discount_notifications" });
    t.index(["status", "id"], "idx_discount_notifications_status");
    t.foreign("campaign_id", "fk_discount_notifications_campaign").references("discount_campaigns.id").onDelete("RESTRICT");
    // A deleted customer account takes its pending notifications with it
    t.foreign("customer_id", "fk_discount_notifications_customer").references("users.id").onDelete("CASCADE");
    t.foreign("product_id", "fk_discount_notifications_product").references("products.id").onDelete("RESTRICT");
  });
  await knex.raw(`
    ALTER TABLE discount_notifications
      ADD CONSTRAINT chk_discount_notifications_sent CHECK (sent_at IS NULL OR status = 'sent')
  `);
};

exports.down = async function (knex) {
  await knex.schema.dropTable("discount_notifications");
  await knex.schema.alterTable("products", (t) => {
    t.dropForeign("discount_campaign_id", "fk_products_discount_campaign");
  });
  await knex.raw("ALTER TABLE products DROP CHECK chk_products_discount");
  await knex.schema.alterTable("products", (t) => {
    t.dropColumn("discount_campaign_id");
    t.dropColumn("list_price");
  });
  await knex.schema.dropTable("discount_campaign_items");
  await knex.schema.dropTable("discount_campaigns");
};

exports.CAMPAIGN_STATUSES = CAMPAIGN_STATUSES;
exports.NOTIFICATION_STATUSES = NOTIFICATION_STATUSES;
