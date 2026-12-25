# Catalogue management for product managers

Status: implemented and tested on the `catalogue-management` branch. Owner: Hasan. Reviewer: Bora. Covers requirement R12 ("product managers shall add/remove products as well as product categories") and keeps the R9 product fields.

This page is the contract for the manager screens. All requests use `VITE_API_BASE_URL` (default `http://localhost:3001`), JSON bodies and `credentials: "include"`, like the rest of the API.

## Endpoints

| Method and path | Who | Request | Success |
| --- | --- | --- | --- |
| `GET /categories` | Everyone | none | `200 { categories: [{ id, name }] }`, active categories by ID |
| `GET /manager/categories` | Product manager | none | `200 { categories: [{ id, name, productCount }] }`. `productCount` counts products on sale |
| `POST /manager/categories` | Product manager | `{ "name": "Turntables" }` | `201 { category: { id, name }, restored }` |
| `DELETE /manager/categories/:id` | Product manager | none | `204`, no body |
| `POST /manager/products` | Product manager | every product field (below) | `201 { product }` in the same shape as `GET /products/:id` |
| `DELETE /manager/products/:id` | Product manager | none | `204`, no body |
| `PATCH /manager/products/:id/stock` | Product manager | `{ quantity, expectedQuantity }` | Unchanged from Sprint 3 |

Guests get `401 UNAUTHENTICATED`. Customers, sales managers and support agents get `403 FORBIDDEN`. Nothing is changed in either case.

## Creating a product

```json
{
  "categoryId": 1,
  "name": "Compact Studio Monitor",
  "model": "DB-CSM5",
  "serialNumber": "DEMO-SPK-0099",
  "description": "Two-way near-field monitor with balanced inputs.",
  "quantityInStock": 5,
  "price": "12499.90",
  "warrantyStatus": "2 years",
  "distributor": "Anadolu Audio Distribution (fictional demo)",
  "image": "speaker.jpg"
}
```

| Field | Rule | Error message (in `error.fields`) |
| --- | --- | --- |
| `categoryId` | An existing, active category | `Choose a category.` / `Choose an existing category.` |
| `name` | 1–150 characters; spaces are trimmed | `Enter a product name (up to 150 characters).` |
| `model` | 1–100 characters | `Enter the model (up to 100 characters).` |
| `serialNumber` | 1–100 characters: letters, digits, `.` `_` `/` `-`. Must be unique, including products that were removed | see table below for duplicates |
| `description` | 1–2000 characters; line breaks are kept | `Enter a description (up to 2000 characters).` |
| `quantityInStock` | Whole number, 0 or more (same limit as the stock API) | `Enter a nonnegative whole stock quantity.` |
| `price` | `"1499.90"`, `"1499.9"` or `1499.9`; 0 or more, at most 2 decimals. Stored exactly and returned as `"1499.90"` | `Enter a price like 1499.90 ...` |
| `warrantyStatus` | 1–100 characters, e.g. `"2 years"` | `Enter the warranty status ...` |
| `distributor` | 1–150 characters | `Enter the distributor ...` |
| `image` | A file name such as `speaker.jpg` (jpg, jpeg, png, webp). The file must exist in `frontend/public/images/` to show a picture | `Enter an image file name ...` |
| `currency` | Optional. If sent it must be `"TRY"` | `The store only uses TRY.` |

Fields not in this table (for example `id` or `isActive`) are ignored. The product appears in `GET /products`, search and `GET /products/:id` immediately.

## What "remove" means

Removing never deletes rows. Orders, invoices, reviews and ratings point to products, and order history must stay readable.

**Product** (`DELETE /manager/products/:id`) takes the product off sale:
- It no longer appears in `GET /products` or search, and `GET /products/:id` returns `404`.
- Carts that still hold it show the line with `problem: "UNAVAILABLE"`, and checkout refuses it with `409 CART_CHANGED`. It cannot be added to a cart again.
- The stock API returns `404` for it.
- Past orders, deliveries, invoices and reviews are unchanged. Orders keep their own name, model and price snapshot.
- Its serial number stays reserved and cannot be reused.
- Removing it again returns `404 PRODUCT_NOT_FOUND`.

**Category** (`DELETE /manager/categories/:id`) can only be removed when **no product on sale** is in it:
- Otherwise the answer is `409 CATEGORY_NOT_EMPTY` with `productCount`. Remove those products first. Moving products between categories is not part of this task.
- A removed category disappears from `GET /categories`, products can no longer be created in it, and removing it again returns `404`.
- Creating a category with the name of a removed one brings the old category back with the same ID. The response then has `"restored": true`.
- Adding a product and removing its category at the same moment cannot leave a product on sale in a removed category. One of the two requests is refused.

## Errors

| Status | `error.code` | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` | A field is missing or invalid; see `error.fields` |
| 404 | `PRODUCT_NOT_FOUND` | Unknown or already removed product |
| 404 | `CATEGORY_NOT_FOUND` | Unknown or already removed category |
| 409 | `SERIAL_NUMBER_TAKEN` | Another product (on sale or removed) uses this serial number |
| 409 | `CATEGORY_NAME_TAKEN` | An active category already has this name; `categoryId` names it |
| 409 | `CATEGORY_NOT_EMPTY` | The category still has products on sale; `productCount` says how many |

## Manager screen

**Product manager → Catalogue** (`/manager/catalogue`, code in `frontend/src/manager/`) adds and removes categories and products. Other roles see "Access denied", and guests are sent to sign in. The server checks the role again on every request.

- Every form checks its fields first and shows the server's answer next to the field it belongs to.
- **Remove** asks for confirmation and says what it means. A category with products on sale has no Remove button.
- The picture of a product is chosen from `frontend/public/images/`. To offer a new picture, add the file there and its name to `PRODUCT_IMAGES` in `productFormLogic.js`.
- If the answer to a request is lost, the lists are loaded again or the form is kept. Sending the same product twice is safe because serial numbers are unique.

To try it: add a category, add a product to it, and open the storefront: both are there. Then remove the product, remove the category, and check that both are gone.

## Notes for the manager screens

- The catalogue filter reads `GET /categories` (`frontend/src/catalog/useCategories.js`), so new and removed categories show up the next time the storefront is opened.
- `DELETE` answers `204` with no body; do not call `response.json()` on it.
- Product cost for profit calculations (R11) is not part of this task. It can be added when the sales-manager reports are built.

## Tests

- `npm test`: `test/catalogValidation.test.js` (every field rule) and `test/catalogManagementRoutes.test.js` (roles, status codes, error shape).
- `npm run test:db`: `db-tests/catalogManagement.spec.js` covers:
  - roles: guest, customer, sales manager
  - invalid fields and duplicate serial numbers
  - catalogue visibility after create and remove
  - an ordered product removed without changing the order
  - a cart holding a removed product
  - removing a category with and without products, and restoring it
  - the stock API on new and removed products
  - adding a product while its category is removed

Database change: migration `20261204000001_add_categories_is_active` adds `categories.is_active` (default `true`).
