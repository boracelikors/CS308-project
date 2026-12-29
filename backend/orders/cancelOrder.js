// Customer cancels a processing order (SCRUM-82, R14).
// Contract: docs/sprint-4-cancellations-returns.md, section 1.
//
// One transaction, with the order row locked (SELECT ... FOR UPDATE):
//   1. the order must belong to this customer (otherwise 404, like GET /orders/:id);
//   2. it must still be "processing" (otherwise 409 ORDER_NOT_CANCELLABLE);
//   3. status -> cancelled + cancelled_at, using WHERE status = 'processing';
//   4. every item's quantity goes back to stock once;
//   5. one refund row for the order total (unique per cancelled order).
// After commit the mock bank pays the refund (payment/refundService.js).
//
// Repeating the request on a cancelled order changes nothing: it answers with the same
// order and the same refund, and only retries the bank if that refund has not been paid yet.
// A product manager marking the order "in transit" at the same moment cannot also win:
// that update needs status = 'processing' too, so exactly one of the two changes the order.
const { processRefund } = require("../payment/refundService");

async function cancelOrder(db, bank, { customerId, orderId, OrderError }) {
  const { refundId, replayed } = await db.transaction(async (trx) => {
    const order = await trx("orders").where({ id: orderId, customer_id: customerId }).forUpdate().first();
    if (!order) throw new OrderError("ORDER_NOT_FOUND", "Order not found.");

    if (order.status === "cancelled") {
      const refund = await trx("refunds").where({ cancelled_order_id: orderId }).first("id");
      return { refundId: refund.id, replayed: true };
    }
    if (order.status !== "processing") {
      throw new OrderError(
        "ORDER_NOT_CANCELLABLE",
        `This order is ${order.status.replace("_", " ")} and can no longer be cancelled.`,
        { currentStatus: order.status }
      );
    }

    const changed = await trx("orders")
      .where({ id: orderId, status: "processing" })
      .update({ status: "cancelled", cancelled_at: trx.fn.now() });
    if (changed !== 1) throw new Error("Order changed while it was locked"); // cannot happen under the lock

    // Product rows in ID order, the same order checkout locks them in
    const items = await trx("order_items").where({ order_id: orderId }).orderBy("product_id").select("product_id", "quantity");
    for (const item of items) {
      // Stock comes back even if the product was taken off sale since; stock and is_active are independent
      await trx("products").where({ id: item.product_id }).increment("quantity_in_stock", item.quantity);
    }

    const [newRefundId] = await trx("refunds").insert({
      order_id: orderId,
      kind: "cancellation",
      cancelled_order_id: orderId,
      amount: order.total_price,
      currency: order.currency,
    });
    return { refundId: newRefundId, replayed: false };
  });

  const refund = await processRefund(db, bank, refundId);
  return { refund, replayed };
}

module.exports = { cancelOrder };
