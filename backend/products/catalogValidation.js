// Input rules for creating products and categories (product managers, R9/R12).
// Pure functions (no database), unit-tested in test/catalogValidation.test.js.
// Limits match the columns in db/migrations/20261110000002_create_catalog.js.

const MAX_STOCK = 2147483647; // same limit as PATCH /manager/products/:id/stock

// Required text: trimmed, inner whitespace collapsed, 1..max characters
function requiredText(value, max) {
  if (typeof value !== "string") return null;
  const text = value.trim().replace(/\s+/g, " ");
  return text.length >= 1 && text.length <= max ? text : null;
}

// Description keeps its line breaks; only the ends are trimmed
function requiredDescription(value, max) {
  if (typeof value !== "string") return null;
  const text = value.trim();
  return text.length >= 1 && text.length <= max ? text : null;
}

// Positive whole number from JSON (number) or a form field (string)
function positiveId(value) {
  const n = typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

// "1499.9", "1499.90" or 1499.9 -> "1499.90". DECIMAL(12,2): at most 10 digits before the point.
function normalizePrice(value) {
  let text;
  if (typeof value === "string") text = value.trim();
  else if (typeof value === "number" && Number.isFinite(value)) text = String(value);
  else return null;
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) return null;
  return `${String(Number(match[1]))}.${(match[2] ?? "").padEnd(2, "0")}`;
}

// Only the six-category demo images exist today; any simple file name the frontend can serve is accepted
const IMAGE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,200}\.(jpg|jpeg|png|webp)$/i;
const SERIAL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;

// Returns { ok: true, value } with database column names, or { ok: false, fields }
function validateNewProduct(body) {
  const input = body && typeof body === "object" ? body : {};
  const fields = {};
  const value = {};

  const categoryId = positiveId(input.categoryId);
  if (categoryId === null) fields.categoryId = "Choose a category.";
  else value.category_id = categoryId;

  const text = [
    ["name", "name", 150, "Enter a product name (up to 150 characters)."],
    ["model", "model", 100, "Enter the model (up to 100 characters)."],
    ["warrantyStatus", "warranty_status", 100, "Enter the warranty status, e.g. \"2 years\" (up to 100 characters)."],
    ["distributor", "distributor", 150, "Enter the distributor (up to 150 characters)."],
  ];
  for (const [field, column, max, message] of text) {
    const v = requiredText(input[field], max);
    if (v === null) fields[field] = message;
    else value[column] = v;
  }

  const description = requiredDescription(input.description, 2000);
  if (description === null) fields.description = "Enter a description (up to 2000 characters).";
  else value.description = description;

  const serial = typeof input.serialNumber === "string" ? input.serialNumber.trim() : "";
  if (!SERIAL_PATTERN.test(serial)) {
    fields.serialNumber = "Enter a serial number: letters, digits, '.', '_', '/' or '-' (up to 100 characters).";
  } else value.serial_number = serial;

  const stock = input.quantityInStock;
  if (!Number.isInteger(stock) || stock < 0 || stock > MAX_STOCK) {
    fields.quantityInStock = "Enter a nonnegative whole stock quantity.";
  } else value.quantity_in_stock = stock;

  const price = normalizePrice(input.price);
  if (price === null) fields.price = "Enter a price like 1499.90 (no negative values, at most 2 decimals).";
  else value.price = price;

  // The store uses one currency (database CHECK). Optional, but if sent it must be TRY.
  if (input.currency !== undefined && input.currency !== "TRY") {
    fields.currency = "The store only uses TRY.";
  } else value.currency = "TRY";

  const image = typeof input.image === "string" ? input.image.trim() : "";
  if (!IMAGE_PATTERN.test(image)) {
    fields.image = "Enter an image file name such as speaker.jpg (jpg, jpeg, png or webp).";
  } else value.image = image;

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, value };
}

function validateNewCategory(body) {
  const name = requiredText(body && typeof body === "object" ? body.name : undefined, 100);
  if (name === null) return { ok: false, fields: { name: "Enter a category name (up to 100 characters)." } };
  return { ok: true, value: { name } };
}

module.exports = { validateNewProduct, validateNewCategory, normalizePrice, positiveId, MAX_STOCK };
