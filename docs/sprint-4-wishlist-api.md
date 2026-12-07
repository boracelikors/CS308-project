# Sprint 4 wishlist API (SCRUM-65)

Customers can save products to look at later. This implements the plan in [sprint-3-wishlist-design.md](sprint-3-wishlist-design.md). The storefront buttons and wishlist page (SCRUM-66) and the discount email (SCRUM-67) build on this contract.

## Setup

From `backend/`, run `npm run migrate`. It adds the `wishlist_items` table. No new environment settings are needed.

## Endpoints

All three endpoints are for signed-in **customers** only. Send the session cookie (`fetch(url, { credentials: "include" })`). Guests receive `401 UNAUTHENTICATED`; staff accounts receive `403 FORBIDDEN`. The customer always comes from the session: a customer ID in the URL or body is ignored. Responses carry `Cache-Control: no-store`.

| Endpoint | Behaviour | Response |
| --- | --- | --- |
| `GET /wishlist` | The signed-in customer's saved products, newest first. | `200 {wishlist}` |
| `PUT /wishlist/items/:productId` | Save a product that is on sale, also when its stock is 0. Saving it again changes nothing. No request body. | `200 {wishlist}`, or `404 PRODUCT_NOT_FOUND` for an unknown or removed-from-sale product |
| `DELETE /wishlist/items/:productId` | Remove the product. Removing something that is not saved is not an error. No request body. | `200 {wishlist}` |

Every successful response returns the whole wishlist, so the page can redraw from one answer:

```json
{
  "wishlist": {
    "items": [
      {
        "productId": 11,
        "name": "Dynamic Broadcast Microphone",
        "image": "microphone.jpg",
        "price": "9990.00",
        "currency": "TRY",
        "quantityInStock": 15,
        "available": true,
        "inStock": true,
        "savedAt": "2026-12-07T15:30:00.000Z"
      }
    ]
  }
}
```

| Field | Meaning |
| --- | --- |
| `price` | The **current** catalogue price as a decimal string, like the catalogue and cart. The wishlist never stores a price, so a discount or price change shows up immediately and orders, invoices and refunds keep their own purchase-time prices. |
| `available` | `false` when the product was taken off sale after it was saved. It stays in the list so the customer can remove it, but it cannot be added to the cart. |
| `inStock` | `true` only when the product is available and its stock is above 0. Out-of-stock products can be saved, for example to wait for a discount or restock. |
| `savedAt` | When the customer saved it (ISO timestamp). |

An empty wishlist is `{"wishlist": {"items": []}}`.

## Storefront notes (SCRUM-66)

- Show a save button on product cards and the product detail page for signed-in customers. For guests, link to sign-in instead of calling the API.
- Use `PUT` to save and `DELETE` to remove. Both are safe to repeat, so a double click or a retry after a network error cannot create duplicates or errors.
- Disable "Add to cart" for items with `available: false` or `inStock: false`.

## Discount handoff (SCRUM-67)

`wishlistRecipients(db, productId)` in `backend/wishlist/wishlistStore.js` returns `[{customerId, name, email}]` for every customer who saved the product while it is on sale. It is for server-side discount code only and is never exposed through a customer endpoint. Call it inside the discount transaction when the discount takes effect, as described in the design document, and write one outbox notification per campaign, customer and product.

## Database

`wishlist_items(customer_id, product_id, created_at)` with the primary key `(customer_id, product_id)`, so the database itself prevents a second row for the same product, also when two saves arrive at the same moment. `customer_id` references `users` (deleted with the account); `product_id` references `products` (products are never deleted, only taken off sale). An index on `product_id` serves the discount recipient lookup.

## Tests

- `npm test`: `test/wishlistRoutes.test.js`, roles, session ownership, ID parsing, error mapping, no-store header and the response shape.
- `npm run test:db`: `db-tests/wishlistFlow.spec.js`, against MySQL with real sign-in: two customer accounts, a guest and a staff account, a zero-stock product, a product taken off sale before and after saving, repeated and simultaneous saves, repeated removal, persistence across sign-out and sign-in, current prices, and the discount recipient lookup.
