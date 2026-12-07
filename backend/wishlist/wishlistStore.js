// Database queries for the customer wishlist (SCRUM-65).
// Every function takes the customer ID from the login session, never from the request.

// One row -> the JSON shape sent to the frontend.
// price stays a decimal string ("18749.90"), like the catalogue and cart.
function toItem(row) {
  const available = Boolean(row.is_active);
  return {
    productId: row.product_id,
    name: row.name,
    image: row.image,
    price: row.price, // current catalogue price, not a saved copy
    currency: row.currency,
    quantityInStock: row.quantity_in_stock,
    // A product taken off sale stays in the wishlist so it can be removed, but cannot be bought
    available,
    inStock: available && row.quantity_in_stock > 0,
    savedAt: row.created_at,
  };
}

async function getWishlist(db, customerId) {
  const rows = await db("wishlist_items as w")
    .join("products as p", "p.id", "w.product_id")
    .where("w.customer_id", customerId)
    .orderBy("w.created_at", "desc") // newest first
    .orderBy("w.product_id", "desc")
    .select(
      "w.product_id",
      "w.created_at",
      "p.name",
      "p.image",
      "p.price",
      "p.currency",
      "p.quantity_in_stock",
      "p.is_active"
    );
  return { items: rows.map(toItem) };
}

// Saves an active product, also when it is out of stock. Saving it again changes nothing.
// Returns false when the product does not exist or is not on sale.
async function saveItem(db, customerId, productId) {
  const product = await db("products").where({ id: productId, is_active: true }).first("id");
  if (!product) return false;
  // INSERT IGNORE on the primary key: two saves at the same moment still give one row
  await db("wishlist_items")
    .insert({ customer_id: customerId, product_id: productId })
    .onConflict(["customer_id", "product_id"])
    .ignore();
  return true;
}

// Removes the customer's entry; removing something that is not saved is not an error.
async function removeItem(db, customerId, productId) {
  await db("wishlist_items").where({ customer_id: customerId, product_id: productId }).del();
}

// For the discount flow (SCRUM-67): customers who saved this product while it is on sale.
// Only staff code may call this; it is never exposed through a customer endpoint.
async function wishlistRecipients(db, productId) {
  return db("wishlist_items as w")
    .join("users as u", "u.id", "w.customer_id")
    .join("products as p", "p.id", "w.product_id")
    .where({ "w.product_id": productId, "p.is_active": true, "u.role": "customer" })
    .orderBy("u.id")
    .select("u.id as customerId", "u.name", "u.email");
}

module.exports = { toItem, getWishlist, saveItem, removeItem, wishlistRecipients };
