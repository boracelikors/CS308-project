// Discount validation and price math (SCRUM-67). No database needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateDiscountRequest, requestHash, discountedPrice } = require("../discounts/discountRules");

const KEY = "0b6f3c1e-9f53-4a43-9a43-5b8e8b1f0a11";
const valid = (over = {}) => validateDiscountRequest({ requestKey: KEY, rate: 20, productIds: [3, 1], ...over });

test("a valid request is accepted and product IDs are sorted", () => {
  assert.deepEqual(valid(), { ok: true, value: { requestKey: KEY, rate: 20, productIds: [1, 3] } });
});

test("the rate must be a whole percent between 1 and 90", () => {
  for (const rate of [0, 91, -5, 12.5, "20", null, undefined, Number.NaN]) {
    const result = valid({ rate });
    assert.equal(result.ok, false, `rate ${rate}`);
    assert.ok(result.fields.rate);
  }
  assert.equal(valid({ rate: 1 }).ok, true);
  assert.equal(valid({ rate: 90 }).ok, true);
});

test("products must be a non-empty list of distinct positive IDs", () => {
  for (const productIds of [[], undefined, "1,2", [0], [-1], [1.5], ["1"], [1, 1], Array.from({ length: 51 }, (_, i) => i + 1)]) {
    const result = valid({ productIds });
    assert.equal(result.ok, false, JSON.stringify(productIds));
    assert.ok(result.fields.productIds);
  }
});

test("a request key is required", () => {
  for (const requestKey of [undefined, "", "short", "a b c d e f g h", 12345678, "x".repeat(65)]) {
    assert.ok(valid({ requestKey }).fields.requestKey, String(requestKey));
  }
});

test("the request hash ignores the key and the product order", () => {
  const a = valid().value;
  const b = validateDiscountRequest({ requestKey: "another-key-123", rate: 20, productIds: [1, 3] }).value;
  assert.equal(requestHash(a), requestHash(b));
  assert.notEqual(requestHash(a), requestHash({ ...a, rate: 25 }));
  assert.notEqual(requestHash(a), requestHash({ ...a, productIds: [1] }));
});

test("discounted prices are exact and round half a kuruş up", () => {
  assert.equal(discountedPrice("24990.00", 20), "19992.00");
  assert.equal(discountedPrice("18749.90", 15), "15937.42"); // 1593741.5 kuruş
  assert.equal(discountedPrice("1499.90", 10), "1349.91");
  assert.equal(discountedPrice("0.10", 90), "0.01");
  assert.equal(discountedPrice("9999999999.99", 1), "9899999999.99"); // DECIMAL(12,2) maximum stays exact
});

test("a discount that would not lower the price is refused", () => {
  assert.equal(discountedPrice("0.01", 1), null);
  assert.equal(discountedPrice("0.00", 50), null);
});
