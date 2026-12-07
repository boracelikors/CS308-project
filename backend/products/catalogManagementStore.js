// Database work for product-manager catalogue changes (R12).
//
// "Remove" never deletes rows. Orders, invoices, reviews and ratings point to products
// with ON DELETE RESTRICT, and order history must stay readable, so:
//   - removing a product sets products.is_active = false: it disappears from the catalogue,
//     GET /products/:id answers 404, carts show it as unavailable and checkout refuses it,
//     but past orders, invoices and reviews are unchanged (they keep their own snapshots);
//   - removing a category sets categories.is_active = false, and is only allowed when the
//     category has no products on sale (409 CATEGORY_NOT_EMPTY otherwise).
// Both checks run in transactions that lock the category row, so a product cannot be
// added to a category while that category is being removed.
const { toProduct } = require("./productStore");

class CatalogError extends Error {
  constructor(code, status, message, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

const notFoundProduct = () => new CatalogError("PRODUCT_NOT_FOUND", 404, "Product not found.");
const notFoundCategory = () => new CatalogError("CATEGORY_NOT_FOUND", 404, "Category not found.");

const PRODUCT_COLUMNS = [
  "p.id", "p.name", "p.model", "p.serial_number", "p.description", "p.category_id",
  "c.name as category", "p.price", "p.currency", "p.quantity_in_stock",
  "p.warranty_status", "p.distributor", "p.image",
];

// Active categories with the number of products on sale in each, for the manager screen
async function listCategoriesWithCounts(db) {
  const rows = await db("categories as c")
    .leftJoin("products as p", function on() {
      this.on("p.category_id", "c.id").andOn("p.is_active", db.raw("true"));
    })
    .where("c.is_active", true)
    .groupBy("c.id", "c.name")
    .orderBy("c.id")
    .select("c.id", "c.name")
    .count({ productCount: "p.id" });
  return rows.map((r) => ({ id: r.id, name: r.name, productCount: Number(r.productCount) }));
}

// Creates a category. A name that belonged to a removed category brings that category
// back (same ID), because category names are unique in the database.
async function createCategory(db, { name }) {
  return db.transaction(async (trx) => {
    const existing = await trx("categories").where({ name }).forUpdate().first("id", "name", "is_active");
    if (existing && existing.is_active) {
      throw new CatalogError("CATEGORY_NAME_TAKEN", 409, "A category with this name already exists.", {
        categoryId: existing.id,
      });
    }
    if (existing) {
      await trx("categories").where({ id: existing.id }).update({ is_active: true });
      return { category: { id: existing.id, name: existing.name }, restored: true };
    }
    const [id] = await trx("categories").insert({ name });
    return { category: { id, name }, restored: false };
  });
}

async function removeCategory(db, id) {
  return db.transaction(async (trx) => {
    const category = await trx("categories").where({ id, is_active: true }).forUpdate().first("id");
    if (!category) throw notFoundCategory();
    const { count } = await trx("products").where({ category_id: id, is_active: true }).count({ count: "id" }).first();
    if (Number(count) > 0) {
      throw new CatalogError(
        "CATEGORY_NOT_EMPTY",
        409,
        "Remove or move the products in this category first.",
        { productCount: Number(count) }
      );
    }
    await trx("categories").where({ id }).update({ is_active: false });
  });
}

// value: the output of validateNewProduct (database column names)
async function createProduct(db, value) {
  const id = await db.transaction(async (trx) => {
    // Lock the category so it cannot be removed while this product is added
    const category = await trx("categories")
      .where({ id: value.category_id, is_active: true })
      .forShare()
      .first("id");
    if (!category) {
      throw new CatalogError("VALIDATION_ERROR", 400, "Some fields are invalid.", {
        fields: { categoryId: "Choose an existing category." },
      });
    }
    // Serial numbers are unique across all products, including ones taken off sale
    const clash = await trx("products").where({ serial_number: value.serial_number }).first("id");
    if (clash) {
      throw new CatalogError("SERIAL_NUMBER_TAKEN", 409, "Another product already uses this serial number.");
    }
    try {
      const [newId] = await trx("products").insert({ ...value, is_active: true });
      return newId;
    } catch (err) {
      // Two managers adding the same serial number at the same moment
      if (err.code === "ER_DUP_ENTRY") {
        throw new CatalogError("SERIAL_NUMBER_TAKEN", 409, "Another product already uses this serial number.");
      }
      throw err;
    }
  });
  const row = await db("products as p")
    .join("categories as c", "c.id", "p.category_id")
    .where("p.id", id)
    .first(PRODUCT_COLUMNS);
  return toProduct(row);
}

// Takes a product off sale. Removing it twice answers 404 the second time.
async function removeProduct(db, id) {
  const changed = await db("products").where({ id, is_active: true }).update({ is_active: false });
  if (changed !== 1) throw notFoundProduct();
}

// Public list for the catalogue filter (GET /categories)
async function listActiveCategories(db) {
  return db("categories").where({ is_active: true }).orderBy("id").select("id", "name");
}

module.exports = {
  CatalogError,
  listCategoriesWithCounts,
  listActiveCategories,
  createCategory,
  removeCategory,
  createProduct,
  removeProduct,
};
