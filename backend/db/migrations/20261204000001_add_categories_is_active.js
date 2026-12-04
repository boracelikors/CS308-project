// Product managers can remove categories (R12). A removed category is kept with
// is_active = false instead of being deleted, because products that were taken off
// sale (and are still referenced by orders, reviews and invoices) keep pointing to it.

exports.up = async function (knex) {
  await knex.schema.alterTable("categories", (t) => {
    // false = removed by a product manager; hidden from GET /categories
    t.boolean("is_active").notNullable().defaultTo(true);
  });
};

exports.down = async function (knex) {
  await knex.schema.alterTable("categories", (t) => {
    t.dropColumn("is_active");
  });
};
