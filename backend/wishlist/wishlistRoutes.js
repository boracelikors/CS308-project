// GET /wishlist, PUT /wishlist/items/:productId, DELETE /wishlist/items/:productId (SCRUM-65)
// Customers only: 401 for guests, 403 for staff. The owner always comes from the session.
const express = require("express");
const { requireRole } = require("../auth/guards");
const wishlistStore = require("./wishlistStore");

const MAX_ID = 4294967295; // products.id is INT UNSIGNED

// "12" -> 12; anything else -> null
function parseProductId(value) {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return id <= MAX_ID ? id : null;
}

// store is injectable so the HTTP tests can run without a database
function createWishlistRouter({ db, store = bindStore(db) }) {
  const router = express.Router();
  router.use(requireRole("customer"));
  // A wishlist is personal: browsers and proxies must not keep a copy
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });

  const send = async (res, customerId) => res.json({ wishlist: await store.getWishlist(customerId) });

  router.get("/", async (req, res) => send(res, req.session.user.id));

  router.put("/items/:productId", async (req, res) => {
    const customerId = req.session.user.id;
    const productId = parseProductId(req.params.productId);
    const saved = productId !== null && (await store.saveItem(customerId, productId));
    if (!saved) {
      return res.status(404).json({
        error: { code: "PRODUCT_NOT_FOUND", message: "This product does not exist or is no longer sold." },
      });
    }
    return send(res, customerId);
  });

  router.delete("/items/:productId", async (req, res) => {
    const customerId = req.session.user.id;
    const productId = parseProductId(req.params.productId);
    if (productId !== null) await store.removeItem(customerId, productId);
    return send(res, customerId);
  });

  return router;
}

function bindStore(db) {
  return {
    getWishlist: (customerId) => wishlistStore.getWishlist(db, customerId),
    saveItem: (customerId, productId) => wishlistStore.saveItem(db, customerId, productId),
    removeItem: (customerId, productId) => wishlistStore.removeItem(db, customerId, productId),
  };
}

module.exports = { createWishlistRouter, parseProductId };
