// Sends the queued wishlist discount emails (SCRUM-67). Same approach as the invoice
// email (SCRUM-36):
//   - it runs after the discount transaction has committed, so a mail problem never
//     undoes a discount; only the notification row changes;
//   - before sending, one conditional UPDATE moves a row to "sending". Only one caller
//     can win it, so a double click or a retry while a send is running never sends twice;
//   - a row stuck in "sending" (the server stopped mid-send) may be tried again after
//     STALE_SENDING_MINUTES;
//   - only an error code is stored, never addresses or server replies.
// Emails of an ended campaign are not sent: the price they announce is gone.
const { formatAmount, mailErrorCode } = require("../invoices/invoiceFormat");

const STALE_SENDING_MINUTES = 10;

// Rows that may be (re)tried: pending, failed, or stuck in "sending"
function claimable(q) {
  return q.whereIn("n.status", ["pending", "failed"]).orWhere((stale) =>
    stale
      .where("n.status", "sending")
      .andWhereRaw("n.last_attempt_at < NOW() - INTERVAL ? MINUTE", [STALE_SENDING_MINUTES])
  );
}

async function claim(db, id) {
  const changed = await db("discount_notifications as n")
    .join("discount_campaigns as c", "c.id", "n.campaign_id")
    .where("n.id", id)
    .andWhere("c.status", "active")
    .andWhere(claimable)
    .update({
      "n.status": "sending",
      "n.attempts": db.raw("?? + 1", ["n.attempts"]),
      "n.last_attempt_at": db.fn.now(),
      "n.last_error": null,
    });
  return changed === 1;
}

async function loadMessageData(db, id) {
  return db("discount_notifications as n")
    .join("users as u", "u.id", "n.customer_id")
    .join("discount_campaigns as c", "c.id", "n.campaign_id")
    .join("discount_campaign_items as i", function on() {
      this.on("i.campaign_id", "n.campaign_id").andOn("i.product_id", "n.product_id");
    })
    .join("products as p", "p.id", "n.product_id")
    .where("n.id", id)
    .first(
      "u.name as customerName",
      "u.email",
      "p.id as productId",
      "p.name as productName",
      "p.currency",
      "c.rate_percent as ratePercent",
      "i.list_price as listPrice",
      "i.discounted_price as discountedPrice"
    );
}

function messageFor(data, storeUrl) {
  const link = `${storeUrl}/products/${data.productId}`;
  return {
    to: data.email,
    subject: `Price drop: ${data.productName} is now ${data.ratePercent}% off`,
    text:
      `Hello ${data.customerName},\n\n` +
      `A product in your saved products is on sale at DOBBY Audiophile House.\n\n` +
      `${data.productName}\n` +
      `Was: ${formatAmount(data.listPrice)} ${data.currency}\n` +
      `Now: ${formatAmount(data.discountedPrice)} ${data.currency} (${data.ratePercent}% off)\n\n` +
      `See the product: ${link}\n\n` +
      "You get this email because you saved this product. Remove it from your saved products to stop these emails.\n\n" +
      "DOBBY Audiophile House",
  };
}

async function sendOne(db, mailer, id, storeUrl) {
  if (!(await claim(db, id))) return; // sent already, being sent, or the campaign ended
  try {
    await mailer.send(messageFor(await loadMessageData(db, id), storeUrl));
    await db("discount_notifications")
      .where({ id, status: "sending" })
      .update({ status: "sent", sent_at: db.fn.now() });
  } catch (err) {
    await db("discount_notifications")
      .where({ id, status: "sending" })
      .update({ status: "failed", last_error: mailErrorCode(err) });
  }
}

// Sends every waiting email of one campaign, one after another. Never throws for mail
// problems; they are stored as "failed" and can be retried from the sales manager screen.
async function deliverCampaignNotifications(db, mailer, campaignId, { storeUrl }) {
  if (!mailer.configured) return;
  const ids = await db("discount_notifications as n")
    .join("discount_campaigns as c", "c.id", "n.campaign_id")
    .where("n.campaign_id", campaignId)
    .andWhere("c.status", "active")
    .andWhere(claimable)
    .orderBy("n.id")
    .pluck("n.id");
  for (const id of ids) {
    await sendOne(db, mailer, id, storeUrl);
  }
}

module.exports = { deliverCampaignNotifications, messageFor, STALE_SENDING_MINUTES };
