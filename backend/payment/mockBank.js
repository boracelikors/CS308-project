// TEST PAYMENT ONLY (SCRUM-34). No real bank is contacted and no money moves.
// Deterministic so the demo and the tests can show both outcomes:
//   card number 4000 0000 0000 0002  -> declined ("card_declined")
//   any other Luhn-valid number      -> approved
// The bank never keeps the full card number or the CVV; it only returns a
// reference and the last four digits for display.
//
// Refunds (SCRUM-82): refund() is idempotent by refundKey (the same key never pays twice)
// and never pays back more than was captured on that charge.
const crypto = require("node:crypto");

const DECLINED_CARD = "4000000000000002";

function createMockBank() {
  // reference -> { amountMinor, refundedMinor, status: "captured" | "voided" }; kept in memory for the demo
  const charges = new Map();
  // refundKey -> the first answer for that key
  const refunds = new Map();

  return {
    // card: { number, expiryMonth, expiryYear, cvv, holderName } (already validated)
    async charge({ amountMinor, card }) {
      if (card.number === DECLINED_CARD) {
        return { approved: false, reason: "card_declined" };
      }
      const reference = `MOCK-${crypto.randomUUID()}`;
      charges.set(reference, { amountMinor, refundedMinor: 0, status: "captured" });
      return { approved: true, reference, cardLast4: card.number.slice(-4) };
    },

    // Gives the money back when the order could not be created after a successful charge
    async void(reference) {
      const charge = charges.get(reference);
      if (charge) charge.status = "voided";
    },

    // Pays amountMinor back on the charge `reference`.
    // A repeated refundKey returns the first answer and pays nothing more.
    // A charge this process never saw (the demo server restarted since checkout) is
    // refunded without a cap: the refunds table in MySQL is the record of what was paid back.
    async refund({ reference, amountMinor, refundKey }) {
      if (refunds.has(refundKey)) return refunds.get(refundKey);
      const charge = charges.get(reference);
      let answer;
      if (!Number.isInteger(amountMinor) || amountMinor < 0) {
        answer = { approved: false, reason: "invalid_amount" };
      } else if (charge && charge.status === "voided") {
        answer = { approved: false, reason: "charge_voided" };
      } else if (charge && charge.refundedMinor + amountMinor > charge.amountMinor) {
        answer = { approved: false, reason: "exceeds_captured" };
      } else {
        if (charge) charge.refundedMinor += amountMinor;
        answer = { approved: true, refundReference: `MOCK-REFUND-${crypto.randomUUID()}` };
      }
      // Only a final answer is remembered; a refused refund can be retried with the same key
      if (answer.approved) refunds.set(refundKey, answer);
      return answer;
    },

    // For tests and debugging only
    capturedCount() {
      return [...charges.values()].filter((c) => c.status === "captured").length;
    },
    refundCount() {
      return refunds.size;
    },
  };
}

module.exports = { createMockBank, DECLINED_CARD };
