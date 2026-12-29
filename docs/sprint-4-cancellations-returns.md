# Order cancellation and product returns

Status: agreed contract, 4 December 2026. Owner: Hasan. Reviewer: Yunus. Implemented in Sprint 5: cancellation in SCRUM-82, returns in SCRUM-83. See the [API page](sprint-5-cancellations-returns-api.md) for what was built and the choices made for the open questions in section 7.

It covers R14 ("an order can only be cancelled if it is in processing status; it can only be refunded if it is in delivered status") and R16 (selective returns within 30 days, sales-manager approval after receipt, purchase-time price, stock returned, customer notified). The stack stays React/Vite + Express + MySQL/Knex, and the rules follow what already exists: session-based roles, `{ error: { code, message } }` errors, exact `DECIMAL` money, the test-only mock bank and request keys for retries.

## Starting point in the current code

| What exists | Why it matters here |
| --- | --- |
| `orders.status` is `processing`, `in_transit` or `delivered`, with `created_at`, `in_transit_at`, `delivered_at` | Cancellation adds one status; returns do not change the order status |
| `order_items.unit_price` is the price actually paid (after any discount) | Every refund uses this, never the current catalogue price |
| `PATCH /orders/:id/status` only moves forward with a conditional `UPDATE ... WHERE status = <read status>` | A cancel and a "mark in transit" at the same moment cannot both win |
| `orders.payment_reference` from the mock bank | Mock refunds are made against this reference |
| One invoice per order, issued at checkout | The invoice is never rewritten; refunds are separate records |
| Popularity counts units in `order_items` (comment in `productStore.js`) | Cancelled orders and refunded units must stop counting |

## 1. Cancelling an order (customer)

`POST /orders/:id/cancel`. Customer only, own order only (another customer's order gives the same `404 ORDER_NOT_FOUND` as today).

- Allowed only while the order is `processing`. The whole order is cancelled; cancelling single items is out of scope.
- In one transaction:
  - the order moves `processing → cancelled` with `cancelled_at`, using `WHERE status = 'processing'`;
  - each item's quantity goes back to stock **once**;
  - one refund record is created for `orders.total_price`.
- After commit, the mock bank refunds that amount against `payment_reference`. The invoice stays as issued; the refund record is the proof of repayment.
- A product that was removed from sale still gets its stock back. Stock and `is_active` are independent.
- Repeating the request on an already cancelled order returns `200` with the same order and the same refund. Nothing is returned to stock twice and nothing is refunded twice.
- Product managers cannot move a cancelled order forward. `cancelled` has no next status, so the existing transition rule already refuses it. Cancelled orders leave the delivery list.

| Status | `error.code` | When |
| --- | --- | --- |
| 409 | `ORDER_NOT_CANCELLABLE` | The order is `in_transit` or `delivered`; `currentStatus` is included |
| 404 | `ORDER_NOT_FOUND` | Unknown order or another customer's order |

## 2. Returning delivered products (customer)

`POST /orders/:id/returns` with `{ requestKey, items: [{ orderItemId, quantity }], reason? }`. Customer only, own order only.

**Eligibility**
- The order must be `delivered`.
- The request must arrive within **30 days of purchase**, as R16 says: `now < orders.created_at + 30 days`, compared on the server in UTC to the second.
- Any items and quantities can be chosen (selective / partial return).
- For each item, the requested quantity plus the quantity in earlier returns that were not rejected must not exceed the quantity bought. A rejected return frees its quantity again.
- One order can have several return requests over time.
- `requestKey` works like checkout: a retry with the same key and body returns the first answer; the same key with a different body is `422 REQUEST_KEY_REUSED`.

The new return starts as `requested`. It does not touch stock or money yet.

| Status | `error.code` | When |
| --- | --- | --- |
| 409 | `ORDER_NOT_DELIVERED` | The order is `processing`, `in_transit` or `cancelled` |
| 409 | `RETURN_WINDOW_EXPIRED` | 30 days after purchase have passed; `deadline` is included |
| 409 | `RETURN_QUANTITY_EXCEEDED` | More units than are still returnable; `returnable` per item is included |
| 400 | `VALIDATION_ERROR` | Empty list, unknown `orderItemId` for this order, quantity not a positive whole number |

## 3. Sales-manager decision after receipt

Return statuses: `requested → received → refunded`, or `requested / received → rejected`.

| Endpoint | Sales manager only | Effect |
| --- | --- | --- |
| `GET /manager/returns?status=` | yes | List returns with order, customer ID, items, purchase-time prices and the refund amount they would get |
| `POST /manager/returns/:id/receive` | yes | `requested → received`, records `received_at`. The product is back in the store |
| `POST /manager/returns/:id/approve` | yes | Only from `received`; see below |
| `POST /manager/returns/:id/reject` | yes | `{ reason }`; from `requested` or `received`. Nothing goes back to stock and nothing is refunded |

**Approval** happens in one transaction, with `WHERE status = 'received'` and the return row locked:
- each returned unit goes back to stock once;
- the refund amount is `Σ order_items.unit_price × returned quantity` (the purchase-time price, discount included);
- one refund record is created (unique per return);
- the return becomes `refunded` with `decided_by` and `decided_at`.

After commit:
- the mock bank refunds the amount against the order's `payment_reference`;
- the customer is emailed the approval and the refunded amount, using the existing invoice mailer and the same "pending → sent / failed, retry" pattern.

**Approval rules**
- Approving before receipt is `409 RETURN_NOT_RECEIVED`. R16 says the refund is authorised "upon receiving the product back".
- Repeating an approval (double click, retry, two managers at once) returns `200` with the same refund. Only one request changes the row; the others find it already `refunded`.
- Approving a rejected return, or rejecting a refunded one, is `409 RETURN_ALREADY_DECIDED`.

## 4. Mock refunds

The mock bank gets `refund({ reference, amountMinor, refundKey })`:
- **Idempotent:** the same `refundKey` (the refund record's ID) never pays twice.
- **Bounded:** it refuses to refund more than was captured minus earlier refunds.

Like checkout, it is a test payment and moves no money.

Refund records keep `pending → completed` (or `failed`, retried later). A bank or mail failure never undoes the stock and status change that was already committed.

## 5. Proposed database changes (Sprint 5 migrations)

- `orders.status`: add `cancelled`; add `cancelled_at`.
- `return_requests`: `id`, `order_id`, `customer_id`, `request_key` (unique with `customer_id`), `request_hash`, `status` (`requested`, `received`, `refunded`, `rejected`), `reason`, `rejection_reason`, `requested_at`, `received_at`, `decided_at`, `decided_by` (FK to users).
- `return_items`: `return_request_id`, `order_item_id`, `quantity` (CHECK > 0), `unit_price` (copied from the order item). Unique `(return_request_id, order_item_id)`.
- `refunds`: `id`, `order_id`, `kind` (`cancellation` or `return`), `return_request_id` (unique, null for cancellations), `cancelled_order_id` (unique, null for returns: one cancellation refund per order), `amount` (CHECK >= 0), `currency`, `status`, `bank_reference`, `created_at`, `completed_at`.
- The returnable-quantity check locks the order row (`FOR UPDATE`) before summing earlier returns, so two return requests at the same moment cannot exceed the bought quantity.
- Popularity and the delivery list exclude cancelled orders and refunded units.

## 6. Worked examples

Prices come from the demo catalogue (`db/seeds/01_catalog.js`). Times are UTC.

**A. Cancel while processing**
Order #41, placed 10 Dec 10:00: 2 × 10-Inch Ported Subwoofer at 18,749.90 = **37,499.80 TRY**, status `processing`.
- Customer cancels → status `cancelled`, subwoofer stock +2, one refund of 37,499.80.
- The customer clicks again → `200`, same refund, stock still +2 (not +4).
- If the manager had already marked it `in_transit` → `409 ORDER_NOT_CANCELLABLE`, `currentStatus: "in_transit"`.

**B. Partial return**
Order #42, placed 1 Dec 10:00, delivered 4 Dec: 2 × Subwoofer (18,749.90) + 1 × Dynamic Broadcast Microphone (9,990.00) = **47,489.80 TRY**.
1. 5 Dec: return 1 subwoofer → `requested`. Sales manager marks `received`, then approves → stock +1, refund **18,749.90**.
2. 8 Dec: return the microphone and 1 more subwoofer → after receipt and approval, refund **28,739.90**. Total refunded 47,489.80, equal to what was paid.
3. 9 Dec: return 1 more subwoofer → `409 RETURN_QUANTITY_EXCEEDED`, `returnable: 0`.
4. If request 2 had been rejected instead, its quantities would be returnable again.

**C. Expired eligibility**
Order #43, placed 1 Nov 10:00:00, delivered 5 Nov. The deadline is **1 Dec 10:00:00**.
- Request on 1 Dec 09:59 → accepted.
- Request on 1 Dec 10:00:01 → `409 RETURN_WINDOW_EXPIRED`, `deadline: "2026-12-01T10:00:00Z"`.
- An order placed 20 Nov but still `in_transit` on 25 Nov → `409 ORDER_NOT_DELIVERED`. It may still be returned after delivery if the 30 days have not passed.

**D. Bought at a discount**
Closed-Back Studio Reference Headphones list at 24,990.00. During a 20% campaign the customer pays **19,992.00** (`order_items.unit_price`). The campaign ends and the price goes back to 24,990.00. The customer returns it on day 12; after receipt and approval the refund is **19,992.00**, not 24,990.00.

**E. Repeated or conflicting approval**
Return #7 is `received` for 1 × Dolby Atmos 7.1.4 Soundbar (64,900.00).
- Two sales managers click approve at the same time → one transaction changes `received → refunded`. Stock +1 once, one refund of 64,900.00 (unique `return_request_id`), one email. Both get `200` with the same refund.
- A later reject on #7 → `409 RETURN_ALREADY_DECIDED`.
- Approving return #8, still `requested` → `409 RETURN_NOT_RECEIVED`.

## 7. Questions for the team before Sprint 5

1. **30-day window:** count from purchase (R16 text, used above) or from delivery? Changing it later is one line in the eligibility check.
2. **Who marks receipt:** the sales manager (used above, keeps the decision with one role) or the product manager as the delivery department?
3. **Refund email:** reuse the invoice mailer and Mailpit setup? Confirm the wording of the email.
4. **Cancelling part of an order:** out of scope as written, since R14 talks about cancelling orders.

## 8. Sprint 5 implementation tasks

| # | Task | Depends on | Estimate |
| --- | --- | --- | --- |
| 1 | Migrations: `cancelled` status and `cancelled_at`, `return_requests`, `return_items`, `refunds`, schema tests | — | 0.5 day |
| 2 | Mock bank `refund()`: idempotent by key, capped at the captured amount; unit tests | — | 0.5 day |
| 3 | `POST /orders/:id/cancel`: one transaction with stock return and refund record; repeat-safe; concurrency test against `PATCH /orders/:id/status` | 1, 2 | 1 day |
| 4 | `POST /orders/:id/returns`: eligibility (delivered, 30 days, returnable quantity), request key; tests for examples B and C | 1 | 1 day |
| 5 | Sales-manager endpoints: list, receive, approve, reject; stock once, purchase-time refund, repeated approval; tests for D and E | 1, 2, 4 | 1.5 days |
| 6 | Refund email using the invoice mailer pattern (pending/sent/failed, retry) | 5 | 0.5 day |
| 7 | Exclude cancelled orders and refunded units from popularity and the delivery list; order detail shows cancellation and returns | 3, 5 | 0.5 day |
| 8 | Frontend: cancel button on processing orders, return form on delivered orders, sales-manager returns screen | 3–5 | 2 days |
| 9 | Seed a development sales-manager account and document the demo steps | 5 | 0.25 day |
