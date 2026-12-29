# Cancellations and returns API

Owner: Hasan. Implements the [Sprint 4 contract](sprint-4-cancellations-returns.md): order cancellation in SCRUM-82, returns in SCRUM-83. All requests use JSON, the login cookie (`credentials: "include"`) and the usual `{ error: { code, message } }` errors. Money is a string with two decimals, in TRY. Payments and refunds go through the **test-only mock bank**; no real money moves.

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

## Database

Migration `20261229000001_add_order_cancellation_and_refunds`: `orders.status` gains `cancelled` and `cancelled_at`; new `refunds` table (one row per repayment, unique per cancelled order, `completed` only with a mock bank reference). Details in [DATABASE.md](../backend/DATABASE.md).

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
