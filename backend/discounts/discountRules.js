// Pure discount rules (SCRUM-67): request validation and price math. No database here,
// so everything is unit-tested directly (test/discountRules.test.js).
// Money stays in integer minor units (kuruş), the same rule as cart/cartMath.js.
const crypto = require("node:crypto");
const { toMinorUnits, formatMinorUnits } = require("../cart/cartMath");

const MIN_RATE = 1;
const MAX_RATE = 90; // a discount never gives a product away
const MAX_PRODUCTS = 50;
const MAX_ID = 4294967295; // products.id is INT UNSIGNED
// Same shape as the cart merge and checkout request keys: a UUID from the browser
const REQUEST_KEY = /^[A-Za-z0-9-]{8,64}$/;

// body: { requestKey, rate, productIds } from the sales manager screen.
// Returns { ok: true, value } or { ok: false, fields }. Product IDs come back sorted,
// so the same products in another order are the same request.
function validateDiscountRequest(body) {
  const fields = {};
  const { requestKey, rate, productIds } = body ?? {};

  if (typeof requestKey !== "string" || !REQUEST_KEY.test(requestKey)) {
    fields.requestKey = "Send a request key (8-64 letters, digits or dashes).";
  }
  if (!Number.isInteger(rate) || rate < MIN_RATE || rate > MAX_RATE) {
    fields.rate = `Enter a whole percent between ${MIN_RATE} and ${MAX_RATE}.`;
  }
  if (!Array.isArray(productIds) || productIds.length === 0) {
    fields.productIds = "Choose at least one product.";
  } else if (productIds.length > MAX_PRODUCTS) {
    fields.productIds = `Choose at most ${MAX_PRODUCTS} products.`;
  } else if (!productIds.every((id) => Number.isInteger(id) && id > 0 && id <= MAX_ID)) {
    fields.productIds = "Product IDs must be positive whole numbers.";
  } else if (new Set(productIds).size !== productIds.length) {
    fields.productIds = "Each product can be chosen only once.";
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, value: { requestKey, rate, productIds: [...productIds].sort((a, b) => a - b) } };
}

// What the request asks for, without the key. A repeated key must carry the same hash.
function requestHash({ rate, productIds }) {
  return crypto.createHash("sha256").update(JSON.stringify({ rate, productIds })).digest("hex");
}

// Discounted price, rounded to the nearest kuruş (half a kuruş rounds up):
// ("24990.00", 20) -> "19992.00", ("18749.90", 15) -> "15937.42" (1593741.5 kuruş -> 1593742).
// Returns null when the discount would not lower the price (for example a 0.01 TRY product).
function discountedPrice(listPrice, rate) {
  const listMinor = toMinorUnits(listPrice);
  const discountedMinor = Math.floor((listMinor * (100 - rate) + 50) / 100);
  if (discountedMinor >= listMinor) return null;
  return formatMinorUnits(discountedMinor);
}

module.exports = { MIN_RATE, MAX_RATE, MAX_PRODUCTS, validateDiscountRequest, requestHash, discountedPrice };
