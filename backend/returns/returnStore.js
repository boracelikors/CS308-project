// Selective returns of delivered items (SCRUM-83, R16).
// Contract: docs/sprint-4-cancellations-returns.md, sections 2 and 3.
//
// Customer request (createReturn), in one transaction with the order row locked:
//   - the order belongs to the customer (else 404) and is delivered (else 409 ORDER_NOT_DELIVERED);
//   - it is less than 30 days since purchase, measured by MySQL's clock (else 409 RETURN_WINDOW_EXPIRED);
//   - each quantity <= bought - already in returns that were not rejected (else 409 RETURN_QUANTITY_EXCEEDED).
//   Locking the order row means two requests for the same order are checked one after the other,
//   so together they can never return more than was bought.
// A request key makes the request repeat-safe: same key + same body -> the first answer.
//
// Sales-manager decisions (section 3):
//   receive  requested -> received (the product is back in the store)
//   approve  received -> refunded: in one transaction, with the return row locked, every
//            returned unit goes back to stock once and one refund row is written for
//            sum(paid unit price x quantity). The mock bank pays it after commit.
//   reject   requested / received -> rejected, with a reason; nothing goes back to stock.
// Repeating a decision that already happened answers with the same result (200, replayed);
// a conflicting one (approve after reject, reject after refund) is 409 RETURN_ALREADY_DECIDED.
const { toMinorUnits, formatMinorUnits } = require("../cart/cartMath");
const { refundView, processRefund } = require("../payment/refundService");
const { returnRequestHash } = require("./returnValidation");

const RETURN_WINDOW_DAYS = 30;

class ReturnError extends Error {
  constructor(code, status, message, extra = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

// ---------- views ----------

async function returnViews(db, where) {
  const requests = await db("return_requests").where(where).orderBy("id", "desc");
  if (requests.length === 0) return [];
  const ids = requests.map((r) => r.id);
  const items = await db("return_items as ri")
    .join("order_items as oi", "oi.id", "ri.order_item_id")
    .whereIn("ri.return_request_id", ids)
    .orderBy("ri.id")
    .select("ri.return_request_id", "ri.order_item_id", "ri.quantity", "ri.unit_price", "oi.product_id", "oi.product_name");
  const refunds = await db("refunds").whereIn("return_request_id", ids);
  const currency = await db("orders").whereIn("id", requests.map((r) => r.order_id)).select("id", "currency");
  const currencyOf = new Map(currency.map((o) => [o.id, o.currency]));

  return requests.map((r) => {
    const mine = items.filter((it) => it.return_request_id === r.id);
    const refundMinor = mine.reduce((sum, it) => sum + toMinorUnits(it.unit_price) * it.quantity, 0);
    const refund = refunds.find((f) => f.return_request_id === r.id);
    return {
      id: r.id,
      orderId: r.order_id,
      customerId: r.customer_id,
      status: r.status,
      reason: r.reason,
      rejectionReason: r.rejection_reason,
      requestedAt: r.requested_at,
      receivedAt: r.received_at,
      decidedAt: r.decided_at,
      refundAmount: formatMinorUnits(refundMinor), // what the customer gets back if approved
      currency: currencyOf.get(r.order_id),
      items: mine.map((it) => ({
        orderItemId: it.order_item_id,
        productId: it.product_id,
        productName: it.product_name,
        quantity: it.quantity,
        unitPrice: it.unit_price, // price paid at purchase, discount included
        lineTotal: formatMinorUnits(toMinorUnits(it.unit_price) * it.quantity),
      })),
      refund: refund ? refundView(refund) : null,
      emailStatus: r.email_status,
    };
  });
}

async function returnView(db, id) {
  const [view] = await returnViews(db, { id });
  return view ?? null;
}

// For the customer's order page: the order's returns, newest first
function listOrderReturns(db, orderId) {
  return returnViews(db, { order_id: orderId });
}

// ---------- customer request ----------

async function replayIfKnown(db, customerId, requestKey, hash) {
  const existing = await db("return_requests").where({ customer_id: customerId, request_key: requestKey }).first("id", "request_hash");
  if (!existing) return null;
  if (existing.request_hash !== hash) {
    throw new ReturnError("REQUEST_KEY_REUSED", 422, "This requestKey was already used for a different return request.");
  }
  return { returnRequest: await returnView(db, existing.id), replayed: true };
}

// value: output of validateReturnRequest. Returns { returnRequest, replayed }.
async function createReturn(db, customerId, orderId, value) {
  const hash = returnRequestHash({ orderId, items: value.items, reason: value.reason });
  const known = await replayIfKnown(db, customerId, value.requestKey, hash);
  if (known) return known;

  let id;
  try {
    id = await db.transaction(async (trx) => {
      const [[order]] = await trx.raw(
        `SELECT id, status, created_at, created_at + INTERVAL ? DAY AS deadline,
                NOW() < created_at + INTERVAL ? DAY AS window_open
           FROM orders WHERE id = ? AND customer_id = ? FOR UPDATE`,
        [RETURN_WINDOW_DAYS, RETURN_WINDOW_DAYS, orderId, customerId]
      );
      if (!order) throw new ReturnError("ORDER_NOT_FOUND", 404, "Order not found.");
      if (order.status !== "delivered") {
        throw new ReturnError("ORDER_NOT_DELIVERED", 409, "Only delivered orders can be returned.", {
          currentStatus: order.status,
        });
      }
      if (!order.window_open) {
        throw new ReturnError(
          "RETURN_WINDOW_EXPIRED",
          409,
          `Returns are possible for ${RETURN_WINDOW_DAYS} days after purchase.`,
          { deadline: order.deadline }
        );
      }

      const orderItems = await trx("order_items").where({ order_id: orderId }).select("id", "quantity", "unit_price");
      const byId = new Map(orderItems.map((it) => [it.id, it]));
      const unknown = value.items.filter((it) => !byId.has(it.orderItemId)).map((it) => it.orderItemId);
      if (unknown.length > 0) {
        throw new ReturnError("VALIDATION_ERROR", 400, "Some fields are invalid.", {
          fields: { items: `These items are not part of order ${orderId}: ${unknown.join(", ")}.` },
        });
      }

      // Units already in returns that were not rejected
      const taken = await trx("return_items as ri")
        .join("return_requests as rr", "rr.id", "ri.return_request_id")
        .where("rr.order_id", orderId)
        .whereNot("rr.status", "rejected")
        .groupBy("ri.order_item_id")
        .select("ri.order_item_id")
        .sum({ quantity: "ri.quantity" });
      const takenOf = new Map(taken.map((t) => [t.order_item_id, Number(t.quantity)]));
      const returnable = value.items.map((it) => ({
        orderItemId: it.orderItemId,
        requested: it.quantity,
        returnable: byId.get(it.orderItemId).quantity - (takenOf.get(it.orderItemId) ?? 0),
      }));
      if (returnable.some((r) => r.requested > r.returnable)) {
        throw new ReturnError("RETURN_QUANTITY_EXCEEDED", 409, "You asked to return more than you can.", {
          returnable: returnable.map(({ orderItemId, returnable: n }) => ({ orderItemId, returnable: n })),
        });
      }

      const [newId] = await trx("return_requests").insert({
        order_id: orderId,
        customer_id: customerId,
        request_key: value.requestKey,
        request_hash: hash,
        reason: value.reason,
      });
      await trx("return_items").insert(
        value.items.map((it) => ({
          return_request_id: newId,
          order_item_id: it.orderItemId,
          quantity: it.quantity,
          unit_price: byId.get(it.orderItemId).unit_price,
        }))
      );
      return newId;
    });
  } catch (err) {
    // The same key sent twice at the same moment: the second insert hits the unique key
    if (err.code === "ER_DUP_ENTRY") {
      const replay = await replayIfKnown(db, customerId, value.requestKey, hash);
      if (replay) return replay;
    }
    throw err;
  }
  return { returnRequest: await returnView(db, id), replayed: false };
}

// ---------- sales-manager decisions ----------

const RETURN_STATUSES = ["requested", "received", "refunded", "rejected"];

const notFound = () => new ReturnError("RETURN_NOT_FOUND", 404, "Return request not found.");
const alreadyDecided = (status) =>
  new ReturnError("RETURN_ALREADY_DECIDED", 409, `This return was already ${status}.`, { currentStatus: status });

// Newest first; optional status filter
function listReturns(db, { status } = {}) {
  return returnViews(db, status ? { status } : {});
}

// Answers for a conditional UPDATE that changed nothing: missing, same step again, or a conflict
async function explainUnchanged(db, id, sameStatus) {
  const row = await db("return_requests").where({ id }).first("status");
  if (!row) throw notFound();
  if (row.status === sameStatus) return { returnRequest: await returnView(db, id), replayed: true };
  throw alreadyDecided(row.status);
}

async function receiveReturn(db, managerId, id) {
  const changed = await db("return_requests")
    .where({ id, status: "requested" })
    .update({ status: "received", received_at: db.fn.now(), received_by: managerId });
  if (changed !== 1) return explainUnchanged(db, id, "received");
  return { returnRequest: await returnView(db, id), replayed: false };
}

async function rejectReturn(db, managerId, id, { reason }) {
  const changed = await db("return_requests")
    .where({ id })
    .whereIn("status", ["requested", "received"])
    .update({ status: "rejected", rejection_reason: reason, decided_at: db.fn.now(), decided_by: managerId });
  if (changed !== 1) return explainUnchanged(db, id, "rejected");
  return { returnRequest: await returnView(db, id), replayed: false };
}

// Returns { returnRequest, refund, replayed }
async function approveReturn(db, bank, managerId, id) {
  const { refundId, replayed } = await db.transaction(async (trx) => {
    const request = await trx("return_requests").where({ id }).forUpdate().first("id", "order_id", "status");
    if (!request) throw notFound();
    if (request.status === "refunded") {
      const refund = await trx("refunds").where({ return_request_id: id }).first("id");
      return { refundId: refund.id, replayed: true };
    }
    if (request.status === "rejected") throw alreadyDecided("rejected");
    if (request.status === "requested") {
      throw new ReturnError("RETURN_NOT_RECEIVED", 409, "Record that the product was received before approving the refund.", {
        currentStatus: "requested",
      });
    }

    const changed = await trx("return_requests")
      .where({ id, status: "received" })
      .update({ status: "refunded", decided_at: trx.fn.now(), decided_by: managerId, email_status: "pending" });
    if (changed !== 1) throw new Error("Return changed while it was locked"); // cannot happen under the lock

    const items = await trx("return_items as ri")
      .join("order_items as oi", "oi.id", "ri.order_item_id")
      .where("ri.return_request_id", id)
      .orderBy("oi.product_id")
      .select("oi.product_id", "ri.quantity", "ri.unit_price");
    let amountMinor = 0;
    for (const item of items) {
      await trx("products").where({ id: item.product_id }).increment("quantity_in_stock", item.quantity);
      amountMinor += toMinorUnits(item.unit_price) * item.quantity; // paid price, never today's price
    }
    const order = await trx("orders").where({ id: request.order_id }).first("currency");
    const [newRefundId] = await trx("refunds").insert({
      order_id: request.order_id,
      kind: "return",
      return_request_id: id,
      amount: formatMinorUnits(amountMinor),
      currency: order.currency,
    });
    return { refundId: newRefundId, replayed: false };
  });

  const refund = await processRefund(db, bank, refundId);
  return { returnRequest: await returnView(db, id), refund, replayed };
}

module.exports = {
  ReturnError,
  RETURN_WINDOW_DAYS,
  RETURN_STATUSES,
  listReturns,
  receiveReturn,
  approveReturn,
  rejectReturn,
  createReturn,
  returnView,
  returnViews,
  listOrderReturns,
};
