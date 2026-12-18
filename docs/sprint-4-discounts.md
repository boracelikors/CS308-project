# Sales manager discounts and wishlist emails (SCRUM-67)

A sales manager chooses products and a percent. The catalogue shows the discounted price at once, and every customer who saved one of those products gets one email per product. It follows the plan in [sprint-3-wishlist-design.md](sprint-3-wishlist-design.md) and uses `wishlistRecipients` from [sprint-4-wishlist-api.md](sprint-4-wishlist-api.md).

## Screen

`/sales` (header link **Discounts**), only for the `sales_manager` role. Demo account (development and test databases only): `sm@dobby.test` / `DemoSales2026`.

- **New discount**: enter a whole percent (1–90) and tick products. Each row shows the current price, how many customers saved it and, once a percent is entered, the new price. Products that already have a discount cannot be ticked.
- **Recent discounts**: each campaign with its products (regular → discounted price) and its emails (sent, waiting, failed). **Send waiting emails** retries failed or unsent ones; **End discount** brings the regular prices back.

The frontend only hides the screen for other roles. The server checks the role on every request.

## API

All routes: 401 `UNAUTHENTICATED` for guests, 403 `FORBIDDEN` for every role except `sales_manager`, `Cache-Control: no-store`.

| Request | Answer |
| --- | --- |
| `GET /sales/products` | `{ products: [{ id, name, category, price, listPrice, currency, quantityInStock, discount: { campaignId, ratePercent } \| null, savedBy }] }` |
| `GET /sales/discounts` | `{ campaigns: [campaign] }`, the 20 newest first |
| `POST /sales/discounts` `{ requestKey, rate, productIds }` | 201 `{ campaign, replayed: false }`; the same request again: 200 `{ campaign, replayed: true }` |
| `POST /sales/discounts/:id/end` | 200 `{ campaign }` (also when it had already ended) |
| `POST /sales/discounts/:id/notifications/send` | 200 `{ campaign }`; 503 `MAIL_NOT_CONFIGURED` without SMTP |

`campaign` = `{ id, ratePercent, status: "active" | "ended", createdAt, endedAt, products: [{ productId, name, listPrice, discountedPrice }], notifications: { pending, sending, sent, failed, total } }`.

Errors of `POST /sales/discounts`:

| Status | Code | When |
| --- | --- | --- |
| 400 | `VALIDATION_ERROR` + `fields` | rate not a whole number 1–90; no products, more than 50, or repeated IDs; missing request key |
| 404 | `PRODUCT_NOT_FOUND` + `productIds` | a product does not exist or is not on sale |
| 409 | `ALREADY_DISCOUNTED` + `productIds` | a product already has an active discount; end that one first |
| 409 | `DISCOUNT_TOO_SMALL` + `productIds` | the discount would not lower the price (e.g. 0.01 TRY) |
| 409 | `REQUEST_KEY_REUSED` | the key was used before for a different rate or product list |

Nothing is saved when any of these happen: no campaign row, no price change, no email.

## Prices

- `products.price` is always the price customers pay now. During a discount, `products.list_price` keeps the regular price and `products.discount_campaign_id` points to the campaign. The catalogue (`GET /products`, `GET /products/:id`) adds `listPrice` and `discountPercent` (both `null` without a discount). Sorting by price, the cart, checkout and the wishlist use the discounted price without any change.
- Rounding: nearest kuruş, half a kuruş up, in integer kuruş (`backend/discounts/discountRules.js`). Example: 18,749.90 TRY at 15% → 15,937.42 TRY.
- Orders and invoices keep `order_items.unit_price`, the price that was paid. Ending a discount never changes them.
- `discount_campaign_items` records the regular and discounted price of every product in a campaign, and is never updated.

## Emails

- In the same transaction as the discount, `discount_notifications` gets one row per campaign, customer and product, for every customer who saved the product. The unique key `(campaign_id, customer_id, product_id)` makes a second row impossible.
- After the answer, the server sends them one by one. A conditional `UPDATE ... SET status = 'sending'` lets only one sender claim a row, so a retry while a send is running never sends twice. A row stuck in `sending` for 10 minutes may be retried.
- Without `SMTP_HOST` nothing is sent; the rows stay `pending` and the screen can send them later. With Mailpit (`SMTP_HOST=127.0.0.1`, `SMTP_PORT=1025`) the emails appear at http://localhost:8025.
- Emails of an ended campaign are not sent any more: the price they announce is gone.

## Repeated requests

The screen sends a new `requestKey` (UUID) for every new discount. If the answer is lost (network or server error), pressing **Apply** again sends the same key. The server answers with the campaign it already created (200, `replayed: true`) and queues no emails. Two identical requests at the same moment: the second waits on the unique key `(created_by, request_key)` and then answers with the first campaign. Changing the form creates a new key.

## Tests

| What | Where |
| --- | --- |
| Role (401/403 on every route, store never called) | `backend/test/discountRoutes.test.js`, `backend/db-tests/discountFlow.spec.js`, `frontend/src/sales/salesDiscount.test.jsx` |
| Price (rounding, catalogue price, order and invoice keep the paid price after the discount ends) | `backend/test/discountRules.test.js`, `backend/test/productStore.test.js`, `backend/db-tests/discountFlow.spec.js`, `frontend/src/sales/discountLogic.test.js`, `frontend/src/sales/salesDiscount.test.jsx` |
| Deduplication (one email per campaign, customer and product; repeated and simultaneous requests; retries never send twice) | `backend/db-tests/discountFlow.spec.js`, `frontend/src/sales/salesDiscount.test.jsx` |

Run: `cd backend && npm test && npm run test:db`, `cd frontend && npm test`.

## Demo

1. `cd backend && npm run db:reset -- --seed`, start Mailpit, the backend and the frontend.
2. Register two customers, save the same product with both, and a second product with one of them.
3. Sign in as `sm@dobby.test`, open **Discounts**, enter 20, tick both products, **Apply**.
4. Mailpit shows three "Price drop" emails; the catalogue shows the new price with the regular one struck through.
5. Buy the product as a customer, then **End discount**: the catalogue price goes back, the order and invoice keep the discounted price.
