// Unit tests for product and category input rules (no database needed)
const test = require("node:test");
const assert = require("node:assert/strict");
const { validateNewProduct, validateNewCategory, normalizePrice } = require("../products/catalogValidation");

const valid = (overrides = {}) => ({
  categoryId: 1,
  name: "  Compact   Studio Monitor  ",
  model: "DB-CSM5",
  serialNumber: "DEMO-SPK-0099",
  description: "Two-way near-field monitor.\nBalanced inputs.",
  quantityInStock: 5,
  price: "12499.9",
  warrantyStatus: "2 years",
  distributor: "Anadolu Audio Distribution (fictional demo)",
  image: "speaker.jpg",
  ...overrides,
});

test("a complete product is accepted and mapped to database columns", () => {
  const result = validateNewProduct(valid());
  assert.equal(result.ok, true);
  assert.deepEqual(result.value, {
    category_id: 1,
    name: "Compact Studio Monitor",
    model: "DB-CSM5",
    serial_number: "DEMO-SPK-0099",
    description: "Two-way near-field monitor.\nBalanced inputs.",
    quantity_in_stock: 5,
    price: "12499.90",
    currency: "TRY",
    warranty_status: "2 years",
    distributor: "Anadolu Audio Distribution (fictional demo)",
    image: "speaker.jpg",
  });
});

test("every R9 field is required", () => {
  const result = validateNewProduct({});
  assert.equal(result.ok, false);
  assert.deepEqual(Object.keys(result.fields).sort(), [
    "categoryId", "description", "distributor", "image", "model", "name",
    "price", "quantityInStock", "serialNumber", "warrantyStatus",
  ]);
  assert.equal(validateNewProduct(undefined).ok, false);
});

test("blank or too long text is rejected", () => {
  assert.ok(validateNewProduct(valid({ name: "   " })).fields.name);
  assert.ok(validateNewProduct(valid({ model: "x".repeat(101) })).fields.model);
  assert.ok(validateNewProduct(valid({ description: "x".repeat(2001) })).fields.description);
  assert.ok(validateNewProduct(valid({ distributor: 42 })).fields.distributor);
});

test("stock must be a nonnegative whole number", () => {
  for (const bad of [-1, 1.5, "3", null, 2147483648]) {
    assert.ok(validateNewProduct(valid({ quantityInStock: bad })).fields.quantityInStock, String(bad));
  }
  assert.equal(validateNewProduct(valid({ quantityInStock: 0 })).ok, true);
});

test("prices are exact, nonnegative and have at most two decimals", () => {
  assert.equal(normalizePrice("1499.9"), "1499.90");
  assert.equal(normalizePrice(1499.9), "1499.90");
  assert.equal(normalizePrice("0"), "0.00");
  assert.equal(normalizePrice("007.5"), "7.50");
  for (const bad of ["-1", "1.999", "abc", "", "12345678901", 1e21, NaN, null]) {
    assert.equal(normalizePrice(bad), null, String(bad));
  }
});

test("category ID, serial number, currency and image formats", () => {
  assert.ok(validateNewProduct(valid({ categoryId: 0 })).fields.categoryId);
  assert.equal(validateNewProduct(valid({ categoryId: "3" })).value.category_id, 3);
  assert.ok(validateNewProduct(valid({ serialNumber: "has space" })).fields.serialNumber);
  assert.ok(validateNewProduct(valid({ currency: "USD" })).fields.currency);
  assert.equal(validateNewProduct(valid({ currency: "TRY" })).ok, true);
  for (const bad of ["../secret.jpg", "speaker", "speaker.exe", "https://x.test/a.jpg"]) {
    assert.ok(validateNewProduct(valid({ image: bad })).fields.image, bad);
  }
});

test("fields a manager must not set are ignored", () => {
  const result = validateNewProduct(valid({ id: 1, is_active: false, isActive: false }));
  assert.equal(result.ok, true);
  assert.equal("id" in result.value, false);
  assert.equal("is_active" in result.value, false);
});

test("category names are trimmed and required", () => {
  assert.deepEqual(validateNewCategory({ name: "  Turntables  " }), { ok: true, value: { name: "Turntables" } });
  assert.equal(validateNewCategory({ name: "" }).ok, false);
  assert.equal(validateNewCategory({ name: "x".repeat(101) }).ok, false);
  assert.equal(validateNewCategory(null).ok, false);
});
