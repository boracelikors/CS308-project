// Pays out one row of the refunds table through the mock bank (SCRUM-82, used again by SCRUM-83).
//
// The refund row is created in the same transaction as the cancellation or return
// decision. This runs after that transaction has committed, so a bank problem can never
// undo the cancellation: the row just stays "failed" with a short error code and is
// paid when the request is repeated.
//
// Repeat-safe: the bank call uses refundKey "refund-<id>", and the mock bank never pays the
// same key twice, so a retry, a double click or two requests at the same moment pay once.
const { toMinorUnits } = require("../cart/cartMath");

function refundView(row) {
  return {
    id: row.id,
    kind: row.kind,
    amount: row.amount,
    currency: row.currency,
    status: row.status,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  };
}

async function loadRefund(db, refundId) {
  return db("refunds as r")
    .join("orders as o", "o.id", "r.order_id")
    .where("r.id", refundId)
    .first("r.*", "o.payment_reference");
}

// Returns the refund (view) after trying to pay it. Never throws for bank problems.
async function processRefund(db, bank, refundId) {
  const refund = await loadRefund(db, refundId);
  if (!refund) throw new Error(`Refund ${refundId} does not exist`);
  if (refund.status === "completed") return refundView(refund);

  await db("refunds").where({ id: refundId }).whereNot({ status: "completed" }).increment("attempts", 1);
  let answer;
  try {
    answer = await bank.refund({
      reference: refund.payment_reference,
      amountMinor: toMinorUnits(refund.amount),
      refundKey: `refund-${refundId}`,
    });
  } catch (err) {
    answer = { approved: false, reason: err.code || "bank_unavailable" };
  }

  if (answer.approved) {
    await db("refunds")
      .where({ id: refundId })
      .whereNot({ status: "completed" })
      .update({ status: "completed", bank_reference: answer.refundReference, completed_at: db.fn.now(), last_error: null });
  } else {
    await db("refunds")
      .where({ id: refundId })
      .whereNot({ status: "completed" })
      .update({ status: "failed", last_error: String(answer.reason).slice(0, 64) });
  }
  return refundView(await loadRefund(db, refundId));
}

module.exports = { processRefund, refundView };
