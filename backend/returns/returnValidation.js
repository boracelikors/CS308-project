// Input rules for return requests and sales-manager decisions (SCRUM-83).
// Pure functions (no database), unit-tested in test/returnValidation.test.js.
const crypto = require("node:crypto");

const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/; // same rule as checkout requestKey
const MAX_ITEMS = 50;
const MAX_QUANTITY = 1000;

const positiveInt = (v, max = 2147483647) => Number.isInteger(v) && v > 0 && v <= max;

function optionalText(value, max) {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const text = value.trim();
  if (text.length === 0) return { ok: true, value: null };
  return text.length <= max ? { ok: true, value: text } : { ok: false };
}

// Body: { requestKey, items: [{ orderItemId, quantity }], reason? }
// Returns { ok: true, value } or { ok: false, fields }
function validateReturnRequest(body) {
  const input = body && typeof body === "object" ? body : {};
  const fields = {};

  if (typeof input.requestKey !== "string" || !REQUEST_KEY.test(input.requestKey)) {
    fields.requestKey = "Send a request key (8-64 letters, digits, - or _), e.g. a UUID.";
  }

  const items = input.items;
  if (!Array.isArray(items) || items.length === 0) {
    fields.items = "Choose at least one item to return.";
  } else if (items.length > MAX_ITEMS) {
    fields.items = `Choose at most ${MAX_ITEMS} items.`;
  } else if (!items.every((it) => it && positiveInt(it.orderItemId) && positiveInt(it.quantity, MAX_QUANTITY))) {
    fields.items = "Each item needs an orderItemId and a positive whole quantity.";
  } else if (new Set(items.map((it) => it.orderItemId)).size !== items.length) {
    fields.items = "Each order item can be listed only once.";
  }

  const reason = optionalText(input.reason, 500);
  if (!reason.ok) fields.reason = "The reason can be at most 500 characters.";

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return {
    ok: true,
    value: {
      requestKey: input.requestKey,
      items: items.map(({ orderItemId, quantity }) => ({ orderItemId, quantity })).sort((a, b) => a.orderItemId - b.orderItemId),
      reason: reason.value,
    },
  };
}

// What the request asks for, without the key. A repeated key must carry the same hash.
function returnRequestHash({ orderId, items, reason }) {
  return crypto.createHash("sha256").update(JSON.stringify({ orderId, items, reason })).digest("hex");
}

// Body of POST /sales/returns/:id/reject: { reason } (required, shown to the customer)
function validateRejection(body) {
  const reason = optionalText(body && typeof body === "object" ? body.reason : undefined, 500);
  if (!reason.ok || reason.value === null) {
    return { ok: false, fields: { reason: "Give a reason for the customer (up to 500 characters)." } };
  }
  return { ok: true, value: { reason: reason.value } };
}

module.exports = { validateReturnRequest, validateRejection, returnRequestHash, MAX_ITEMS };
