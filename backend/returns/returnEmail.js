// Tells the customer that a return was approved and how much was refunded (SCRUM-83, R16).
// Same pattern as the invoice email (invoices/invoiceEmail.js):
//   - runs after the approval transaction has committed, so a mail problem never undoes it;
//   - one UPDATE moves the email to "sending"; only one request can win it, so a double click,
//     a repeated approval or two managers at once send one email;
//   - a failure is stored as "failed" with a short code and is retried by approving again.
// Nothing here logs addresses or the message.
const { returnView } = require("./returnStore");
const { mailErrorCode } = require("../invoices/invoiceFormat");
const { STALE_SENDING_MINUTES } = require("../invoices/invoiceEmail");

async function claimSend(db, returnId) {
  const changed = await db("return_requests")
    .where({ id: returnId, status: "refunded" })
    .andWhere((q) =>
      q.whereIn("email_status", ["pending", "failed"]).orWhere((stale) =>
        stale
          .where("email_status", "sending")
          .andWhereRaw("email_last_attempt_at < NOW() - INTERVAL ? MINUTE", [STALE_SENDING_MINUTES])
      )
    )
    .update({
      email_status: "sending",
      email_attempts: db.raw("email_attempts + 1"),
      email_last_attempt_at: db.fn.now(),
      email_last_error: null,
    });
  return changed === 1;
}

function messageFor(customer, ret) {
  const lines = ret.items.map((it) => `  ${it.quantity} x ${it.productName} at ${it.unitPrice} ${ret.currency}`);
  return {
    to: customer.email,
    subject: `Your DOBBY Audiophile House return #${ret.id} was refunded`,
    text:
      `Hello ${customer.name},\n\n` +
      `We received the items you returned from order #${ret.orderId} and approved your return:\n` +
      `${lines.join("\n")}\n\n` +
      `Refunded: ${ret.refundAmount} ${ret.currency} to the card you paid with (test payment, no real money moves).\n\n` +
      "DOBBY Audiophile House",
  };
}

// Returns the email status after this call. Never throws for mail problems.
async function sendReturnRefundEmail(db, mailer, returnId) {
  if (await claimSend(db, returnId)) {
    try {
      const ret = await returnView(db, returnId);
      const customer = await db("users").where({ id: ret.customerId }).first("name", "email");
      await mailer.send(messageFor(customer, ret));
      await db("return_requests")
        .where({ id: returnId, email_status: "sending" })
        .update({ email_status: "sent", email_sent_at: db.fn.now() });
    } catch (err) {
      await db("return_requests")
        .where({ id: returnId, email_status: "sending" })
        .update({ email_status: "failed", email_last_error: mailErrorCode(err) });
    }
  }
  return (await db("return_requests").where({ id: returnId }).first("email_status")).email_status;
}

module.exports = { sendReturnRefundEmail };
