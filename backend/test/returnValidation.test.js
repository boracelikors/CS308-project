// Unit tests for return request and rejection input rules (SCRUM-83). No database needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateReturnRequest, validateRejection, returnRequestHash } = require("../returns/returnValidation");

const body = (overrides = {}) => ({
  requestKey: "3f1c2a9e-8b7d-4c6e-9f00-1a2b3c4d5e6f",
  items: [{ orderItemId: 12, quantity: 1 }, { orderItemId: 10, quantity: 2 }],
  reason: "  Too large for my room  ",
  ...overrides,
});

test("a valid request is accepted, items sorted and the reason trimmed", () => {
  const result = validateReturnRequest(body());
  assert.equal(result.ok, true);
  assert.deepEqual(result.value.items, [{ orderItemId: 10, quantity: 2 }, { orderItemId: 12, quantity: 1 }]);
  assert.equal(result.value.reason, "Too large for my room");
  assert.equal(validateReturnRequest(body({ reason: undefined })).value.reason, null);
});

test("request key, items and quantities are required and checked", () => {
  assert.ok(validateReturnRequest(body({ requestKey: "short" })).fields.requestKey);
  for (const items of [undefined, [], [{ orderItemId: 1, quantity: 0 }], [{ orderItemId: 1, quantity: 1.5 }], [{ orderItemId: "1", quantity: 1 }], [null]]) {
    assert.ok(validateReturnRequest(body({ items })).fields.items, JSON.stringify(items));
  }
  assert.ok(validateReturnRequest(body({ items: [{ orderItemId: 1, quantity: 1 }, { orderItemId: 1, quantity: 2 }] })).fields.items, "duplicate item");
  assert.ok(validateReturnRequest(body({ reason: "x".repeat(501) })).fields.reason);
  assert.equal(validateReturnRequest(undefined).ok, false);
});

test("the request hash ignores the key and item order but not the content", () => {
  const a = validateReturnRequest(body()).value;
  const b = validateReturnRequest(body({ requestKey: "another-key-123", items: [...body().items].reverse() })).value;
  const c = validateReturnRequest(body({ items: [{ orderItemId: 10, quantity: 1 }] })).value;
  const hash = (v) => returnRequestHash({ orderId: 4, items: v.items, reason: v.reason });
  assert.equal(hash(a), hash(b));
  assert.notEqual(hash(a), hash(c));
  assert.notEqual(returnRequestHash({ orderId: 5, items: a.items, reason: a.reason }), hash(a), "another order, another hash");
});

test("a rejection needs a reason for the customer", () => {
  assert.deepEqual(validateRejection({ reason: " Item was damaged by use " }), { ok: true, value: { reason: "Item was damaged by use" } });
  for (const bad of [undefined, {}, { reason: "   " }, { reason: 5 }, { reason: "x".repeat(501) }]) {
    assert.equal(validateRejection(bad).ok, false, JSON.stringify(bad));
  }
});
