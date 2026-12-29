# Cancellations and returns API

Owner: Hasan. Implements the [Sprint 4 contract](sprint-4-cancellations-returns.md): order cancellation in SCRUM-82, returns in SCRUM-83. Two choices left open in the contract were settled by the Sprint 5 tasks: the 30 days count from **purchase**, and the **sales manager** records that the product was received. The sales-manager endpoints live under `/sales/returns`, next to the team's other sales-manager endpoints, instead of the `/manager/returns` proposed in the contract. All requests use JSON, the login cookie (`credentials: "include"`) and the usual `{ error: { code, message } }` errors. Money is a string with two decimals, in TRY. Payments and refunds go through the **test-only mock bank**; no real money moves.

## Cancel an order (SCRUM-82)

`POST /orders/:id/cancel` — customer only, own order only. No body.

| Rule | Behaviour |
| --- | --- |
| Only `processing` orders | `in_transit` or `delivered` → `409 ORDER_NOT_CANCELLABLE` with `currentStatus` |
| Whole order | Every item's quantity goes back to stock **once**, in the same transaction as the status change |
| One refund | One refund row for the order total; the database refuses a second one for the same order |
| Repeat-safe | Repeating the request answers `200` with the same order and refund, `replayed: true` and header `Idempotent-Replayed: true`. Nothing goes back to stock twice and the bank pays once |
| Bank problem | The cancellation stays. The refund is `failed`; sending the cancel request again pays it |
| Race with dispatch | A product manager marking the order `in_transit` at the same moment: exactly one of the two succeeds, the other gets `409` |
| Not yours | Another customer's order, or a missing one → `404 ORDER_NOT_FOUND`. Guests `401`, staff `403` |

Success:

```json
{
  "order": { "id": 41, "status": "cancelled", "cancelledAt": "2026-12-29T20:15:03.000Z", "total": "37499.80", "items": [ ... ],
             "refunds": [{ "id": 3, "kind": "cancellation", "amount": "37499.80", "currency": "TRY", "status": "completed", "createdAt": "...", "completedAt": "..." }] },
  "refund": { "id": 3, "kind": "cancellation", "amount": "37499.80", "currency": "TRY", "status": "completed", "createdAt": "...", "completedAt": "..." },
  "replayed": false
}
```

`refund.status` is `completed` when the mock bank paid, `failed` when it did not (repeat the request), and briefly `pending` while it runs.

Other changes:
- `GET /orders/:id` now includes `cancelledAt` and `refunds` (cancellation and, from SCRUM-83, returns).
- The order status can be `cancelled`. The frontend labels it "Cancelled" and shows "Order received → Cancelled" instead of the delivery steps.
- Cancelled orders are left out of the product managers' delivery list (`GET /deliveries`) and do not count as sales for popularity sorting. `PATCH /orders/:id/status` refuses them (`409`, no next status).

## Return delivered items (SCRUM-83)

### Customer: request a return

`POST /orders/:id/returns` — customer only, own order only.

```json
{ "requestKey": "3f1c2a9e-8b7d-4c6e-9f00-1a2b3c4d5e6f",
  "items": [{ "orderItemId": 57, "quantity": 1 }],
  "reason": "Too much bass for my room" }
```

| Rule | Behaviour |
| --- | --- |
| Delivered orders only | Otherwise `409 ORDER_NOT_DELIVERED` with `currentStatus` |
| 30 days from **purchase** | Checked with MySQL's clock against `orders.created_at`. Afterwards `409 RETURN_WINDOW_EXPIRED` with `deadline` |
| Any items, any quantities | Partial returns allowed, and several requests per order |
| Quantity cap | Requested + already in returns that were not rejected ≤ bought. Otherwise `409 RETURN_QUANTITY_EXCEEDED` with `returnable` per item. Two requests at the same moment are checked one after the other (order row lock) |
| Items of this order only | Otherwise `400 VALIDATION_ERROR` (`fields.items`) |
| `requestKey` | Same key + same body → `200` with the first request (`Idempotent-Replayed: true`). Same key + different body → `422 REQUEST_KEY_REUSED` |
| Not yours | `404 ORDER_NOT_FOUND`. Guests `401`, staff `403` |

Success: `201 { returnRequest, replayed: false }`. A request starts as `requested`; stock and money change only on approval.

`returnRequest`: `{ id, orderId, customerId, status, reason, rejectionReason, requestedAt, receivedAt, decidedAt, refundAmount, currency, items: [{ orderItemId, productId, productName, quantity, unitPrice, lineTotal }], refund, emailStatus }`. `unitPrice` and `refundAmount` use the price **paid at purchase**, discount included. `GET /orders/:id` lists the order's `returns`.

### Sales manager: decide

All under `/sales/returns`, sales manager only (guests `401`, other roles `403`), next to the team's other sales-manager endpoints.

| Endpoint | Effect |
| --- | --- |
| `GET /sales/returns?status=requested` | Return requests, newest first. Optional status filter: `requested`, `received`, `refunded`, `rejected` |
| `POST /sales/returns/:id/receive` | `requested → received`: the product is back in the store. Repeating it answers `200` with `replayed: true` |
| `POST /sales/returns/:id/approve` | `received → refunded`. In one transaction: every returned unit goes back to stock **once**, one refund row for `Σ paid unit price × quantity`. After commit, the mock bank pays it and the customer gets an email with the refunded amount |
| `POST /sales/returns/:id/reject` | `{ "reason": "..." }` (required). From `requested` or `received`. Nothing goes back to stock, nothing is refunded, and the quantity becomes returnable again |

Answers: `200 { returnRequest, refund?, replayed }`.

| Status | `error.code` | When |
| --- | --- | --- |
| 409 | `RETURN_NOT_RECEIVED` | Approving before the product was received |
| 409 | `RETURN_ALREADY_DECIDED` | Approving a rejected return, rejecting a refunded one, receiving a decided one; `currentStatus` included |
| 404 | `RETURN_NOT_FOUND` | Unknown return |

**Repeated approval** (double click, retry, two managers at once): one request changes the row. Stock comes back once, the bank pays once and one email is sent. Every answer is `200` with the same refund.

**Email**: works like the invoice email: `pending → sending → sent`, or `failed` with a short code. Approving again retries a failed email and never sends a second one. A mail problem never undoes the refund.

**Popularity**: refunded units no longer count as sales. Returns do not change the order status (it stays `delivered`).

### Worked examples (from the contract, all covered by tests)

| Example | Result |
| --- | --- |
| **B. Partial return:** 2 × subwoofer (18,749.90) + 1 × microphone (9,990.00) = 47,489.80 | Return 1 subwoofer → refund **18,749.90**. Later the microphone + the other subwoofer → **28,739.90**. A third request → `RETURN_QUANTITY_EXCEEDED` |
| **C. Expired:** bought 30 days and 1 minute ago | `RETURN_WINDOW_EXPIRED` with `deadline`. At 29 days 23 hours it is accepted |
| **D. Discount:** headphones 24,990.00 at 20% off → paid 19,992.00; the campaign then ends | Refund **19,992.00**, not 24,990.00 |
| **E. Repeated approval:** two approvals at the same moment, then a third | One refund, stock +1 once, one bank payout, one email. A later reject → `RETURN_ALREADY_DECIDED` |

## Database

- `20261229000001_add_order_cancellation_and_refunds`: `orders.status` gains `cancelled` and `cancelled_at`; new `refunds` table (one row per repayment, unique per cancelled order and per return, `completed` only with a mock bank reference).
- `20261229000002_create_returns`: `return_requests` and `return_items` (paid unit price copied from the order item).

Details in [DATABASE.md](../backend/DATABASE.md).

## Tests

- `npm test`: `test/mockBankRefund.test.js` (refund once per key, never above the captured amount), `test/cancelRoutes.test.js` (roles, status codes, replay header).
- `npm run test:db`: `db-tests/cancelFlow.spec.js`:
  - cancel with stock back and refund;
  - retry and two simultaneous cancels;
  - **cancel racing a dispatch** (six rounds);
  - in-transit and delivered refused;
  - cancelled order cannot ship;
  - owner, guest and staff access;
  - bank failure, then a retry that pays;
  - database uniqueness;
  - delivery list and popularity.
- `npm test`: `test/returnValidation.test.js` and `test/salesReturnRoutes.test.js` (roles, status codes, replay header, rejection reason).
- `npm run test:db`: `db-tests/returnsFlow.spec.js`:
  - partial return and the quantity cap, also with two requests at the same moment;
  - not delivered, expired window, request key, owner and foreign items;
  - examples B, D and E;
  - approve before receipt, rejection, roles and the status filter;
  - popularity;
  - one email, and a failed email retried.
