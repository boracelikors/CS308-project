// Unit test for the row -> JSON mapping (no database needed)
const test = require("node:test");
const assert = require("node:assert/strict");
const { toProduct } = require("../products/productStore");

test("toProduct keeps the exact price string and exposes stock", () => {
  const product = toProduct({
    id: 10, name: "Sub", model: "M", serial_number: "S", description: "D", category_id: 3,
    category: "Subwoofers", price: "18749.90", currency: "TRY", quantity_in_stock: 0,
    warranty_status: "2 years", distributor: "X", image: "subwoofer.jpg",
  });
  assert.equal(product.price, "18749.90");
  assert.equal(product.quantityInStock, 0);
  assert.equal(product.inStock, false);
  assert.equal(product.category, "Subwoofers");
  assert.equal(product.serialNumber, "S");
  assert.equal("cost" in product, false); // the cost price is never sent to customers
});
test("toProduct shows the regular price and the percent off only during a discount (SCRUM-67)", () => {
  const base = {
    id: 11, name: "Headphones", model: "M", serial_number: "S", description: "D", category_id: 4,
    category: "Headphones", price: "19992.00", currency: "TRY", quantity_in_stock: 5,
    warranty_status: "2 years", distributor: "X", image: "headphones.jpg",
  };
  const onSale = toProduct({ ...base, list_price: "24990.00", discount_percent: 20 });
  assert.equal(onSale.price, "19992.00"); // the price customers pay
  assert.equal(onSale.listPrice, "24990.00");
  assert.equal(onSale.discountPercent, 20);
  const regular = toProduct({ ...base, list_price: null, discount_percent: null });
  assert.equal(regular.listPrice, null);
  assert.equal(regular.discountPercent, null);
  // Rows from other queries without the discount columns still map cleanly
  assert.equal(toProduct(base).listPrice, null);
});
