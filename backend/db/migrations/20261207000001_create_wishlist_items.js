// SCRUM-65: customer wishlist (design: docs/sprint-3-wishlist-design.md).
// One row per saved product. The primary key (customer_id, product_id) makes saving
// the same product twice impossible, so a repeated "save" never adds a second row.
// Rows point at the live catalogue; prices are never copied here, so a wishlist can
// never change an order, invoice or refund.

exports.up = async function (knex) {
  await knex.schema.createTable("wishlist_items", (t) => {
    t.integer("customer_id").unsigned().notNullable();
    t.integer("product_id").unsigned().notNullable();
    t.dateTime("created_at").notNullable().defaultTo(knex.fn.now());
    t.primary(["customer_id", "product_id"]);

    // Deleting an account removes its wishlist; products are never deleted (is_active = false instead)
    t.foreign("customer_id", "fk_wishlist_customer").references("users.id").onDelete("CASCADE");
    t.foreign("product_id", "fk_wishlist_product").references("products.id").onDelete("RESTRICT");
    // Discount notifications (SCRUM-67) look up everyone who saved one product
    t.index(["product_id"], "idx_wishlist_product");
  });
};

exports.down = async function (knex) {
  await knex.schema.dropTable("wishlist_items");
};
