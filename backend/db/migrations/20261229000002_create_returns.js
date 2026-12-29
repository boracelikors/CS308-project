// SCRUM-83: selective returns of delivered items (R16).
// Contract: docs/sprint-4-cancellations-returns.md, sections 2, 3 and 5.
//
// return_requests: one customer request (one or more items of one delivered order).
//   requested -> received (sales manager has the product back) -> refunded
//   requested / received -> rejected
// return_items: which order items and how many; unit_price is copied from the order item,
//   so a refund always uses the price the customer paid (discount included).
// refunds.return_request_id (created in SCRUM-82) now points here: one refund per return.
// The refund email follows the invoice email pattern: pending -> sending -> sent / failed.

exports.up = async function (knex) {
  await knex.schema.createTable("return_requests", (t) => {
    t.increments("id").primary();
    t.integer("order_id").unsigned().notNullable();
    t.integer("customer_id").unsigned().notNullable();
    t.string("request_key", 64).notNullable();
    t.string("request_hash", 64).notNullable(); // SHA-256 of the items and reason
    t.enu("status", ["requested", "received", "refunded", "rejected"]).notNullable().defaultTo("requested");
    t.string("reason", 500).nullable();
    t.string("rejection_reason", 500).nullable();
    t.dateTime("requested_at").notNullable().defaultTo(knex.fn.now());
    t.dateTime("received_at").nullable();
    t.integer("received_by").unsigned().nullable();
    t.dateTime("decided_at").nullable();
    t.integer("decided_by").unsigned().nullable();
    // Refund email, set to "pending" when the return is approved
    t.enu("email_status", ["pending", "sending", "sent", "failed"]).nullable();
    t.integer("email_attempts").unsigned().notNullable().defaultTo(0);
    t.dateTime("email_last_attempt_at").nullable();
    t.string("email_last_error", 64).nullable();
    t.dateTime("email_sent_at").nullable();

    t.foreign("order_id", "fk_return_requests_order").references("orders.id");
    t.foreign("customer_id", "fk_return_requests_customer").references("users.id");
    t.foreign("received_by", "fk_return_requests_received_by").references("users.id");
    t.foreign("decided_by", "fk_return_requests_decided_by").references("users.id");
    t.unique(["customer_id", "request_key"], { indexName: "uq_return_requests_customer_key" });
    t.index(["order_id"], "idx_return_requests_order");
    t.index(["status", "requested_at"], "idx_return_requests_status");
  });

  await knex.raw(`
    ALTER TABLE return_requests
      ADD CONSTRAINT chk_return_requests_received CHECK (status NOT IN ('received', 'refunded') OR received_at IS NOT NULL),
      ADD CONSTRAINT chk_return_requests_decided CHECK ((status IN ('refunded', 'rejected')) = (decided_at IS NOT NULL)),
      ADD CONSTRAINT chk_return_requests_rejection CHECK (status <> 'rejected' OR rejection_reason IS NOT NULL),
      ADD CONSTRAINT chk_return_requests_email CHECK (email_status IS NULL OR status = 'refunded')
  `);

  await knex.schema.createTable("return_items", (t) => {
    t.increments("id").primary();
    t.integer("return_request_id").unsigned().notNullable();
    t.integer("order_item_id").unsigned().notNullable();
    t.integer("quantity").notNullable();
    t.decimal("unit_price", 12, 2).notNullable(); // copied from order_items.unit_price

    t.foreign("return_request_id", "fk_return_items_request").references("return_requests.id");
    t.foreign("order_item_id", "fk_return_items_order_item").references("order_items.id");
    t.unique(["return_request_id", "order_item_id"], { indexName: "uq_return_items_request_item" });
  });
  await knex.raw(`
    ALTER TABLE return_items
      ADD CONSTRAINT chk_return_items_quantity_positive CHECK (quantity > 0),
      ADD CONSTRAINT chk_return_items_price_nonnegative CHECK (unit_price >= 0)
  `);

  await knex.schema.alterTable("refunds", (t) => {
    t.foreign("return_request_id", "fk_refunds_return_request").references("return_requests.id");
  });
};

// Rolling back is only used to rebuild development and test databases; return refunds go with the returns
exports.down = async function (knex) {
  await knex.schema.alterTable("refunds", (t) => {
    t.dropForeign("return_request_id", "fk_refunds_return_request");
  });
  await knex("refunds").where({ kind: "return" }).del();
  await knex.schema.dropTable("return_items");
  await knex.schema.dropTable("return_requests");
};
