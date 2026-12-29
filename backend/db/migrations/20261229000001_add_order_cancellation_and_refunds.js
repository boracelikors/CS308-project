// SCRUM-82: order cancellation (R14) and refund records.
// Contract: docs/sprint-4-cancellations-returns.md, sections 1, 4 and 5.
//
// orders.status gains "cancelled" (with cancelled_at). Every repayment, for a cancelled
// order now and for an approved return in SCRUM-83, is one row in `refunds`. A refund
// row is written in the same transaction as the status and stock change; the mock bank
// is called after commit, so a bank problem never undoes a cancellation and the refund
// can simply be tried again (status pending/failed -> completed).

exports.up = async function (knex) {
  await knex.raw(`
    ALTER TABLE orders
      MODIFY status ENUM('processing', 'in_transit', 'delivered', 'cancelled') NOT NULL DEFAULT 'processing',
      ADD COLUMN cancelled_at DATETIME NULL AFTER delivered_at,
      ADD CONSTRAINT chk_orders_cancelled_at CHECK (cancelled_at IS NULL OR status = 'cancelled')
  `);

  await knex.schema.createTable("refunds", (t) => {
    t.increments("id").primary();
    t.integer("order_id").unsigned().notNullable();
    t.enu("kind", ["cancellation", "return"]).notNullable();
    // Set for cancellations only; unique, so an order can never get two cancellation refunds
    t.integer("cancelled_order_id").unsigned().nullable().unique("uq_refunds_cancelled_order");
    // Set for returns only (SCRUM-83 adds the foreign key); unique: one refund per return
    t.integer("return_request_id").unsigned().nullable().unique("uq_refunds_return_request");
    t.decimal("amount", 12, 2).notNullable();
    t.string("currency", 3).notNullable().defaultTo("TRY");
    t.enu("status", ["pending", "completed", "failed"]).notNullable().defaultTo("pending");
    t.string("bank_reference", 64).nullable(); // mock bank refund reference once completed
    t.integer("attempts").unsigned().notNullable().defaultTo(0);
    t.string("last_error", 64).nullable(); // short error code only, never card data
    t.dateTime("created_at").notNullable().defaultTo(knex.fn.now());
    t.dateTime("completed_at").nullable();

    t.foreign("order_id", "fk_refunds_order").references("orders.id").onDelete("RESTRICT");
    t.index(["order_id"], "idx_refunds_order");
    t.index(["status"], "idx_refunds_status");
  });

  await knex.raw(`
    ALTER TABLE refunds
      ADD CONSTRAINT chk_refunds_amount_nonnegative CHECK (amount >= 0),
      ADD CONSTRAINT chk_refunds_currency CHECK (currency = 'TRY'),
      ADD CONSTRAINT chk_refunds_kind_link CHECK (
        (kind = 'cancellation' AND cancelled_order_id IS NOT NULL AND return_request_id IS NULL) OR
        (kind = 'return' AND return_request_id IS NOT NULL AND cancelled_order_id IS NULL)
      ),
      ADD CONSTRAINT chk_refunds_completed CHECK ((status = 'completed') = (completed_at IS NOT NULL AND bank_reference IS NOT NULL))
  `);
};

// Rolling back is only used to rebuild development and test databases (npm run db:reset,
// the db tests). The old status list has no "cancelled", so cancelled orders become
// "processing" again and their refund records are dropped.
exports.down = async function (knex) {
  await knex.schema.dropTable("refunds");
  await knex.raw("ALTER TABLE orders DROP CHECK chk_orders_cancelled_at");
  await knex("orders").where({ status: "cancelled" }).update({ status: "processing" });
  await knex.raw(`
    ALTER TABLE orders
      DROP COLUMN cancelled_at,
      MODIFY status ENUM('processing', 'in_transit', 'delivered') NOT NULL DEFAULT 'processing'
  `);
};
