// Unit tests for mock bank refunds (SCRUM-82). No database needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const { createMockBank } = require("../payment/mockBank");

const CARD = { number: "4242424242424242" };

test("a refund pays back once per refund key", async () => {
  const bank = createMockBank();
  const { reference } = await bank.charge({ amountMinor: 10000, card: CARD });
  const first = await bank.refund({ reference, amountMinor: 10000, refundKey: "refund-1" });
  const again = await bank.refund({ reference, amountMinor: 10000, refundKey: "refund-1" });
  assert.equal(first.approved, true);
  assert.match(first.refundReference, /^MOCK-REFUND-/);
  assert.deepEqual(again, first, "a repeated key returns the first answer");
  assert.equal(bank.refundCount(), 1);
});

test("refunds never exceed the captured amount", async () => {
  const bank = createMockBank();
  const { reference } = await bank.charge({ amountMinor: 10000, card: CARD });
  assert.equal((await bank.refund({ reference, amountMinor: 6000, refundKey: "a" })).approved, true);
  assert.deepEqual(await bank.refund({ reference, amountMinor: 5000, refundKey: "b" }), {
    approved: false,
    reason: "exceeds_captured",
  });
  assert.equal((await bank.refund({ reference, amountMinor: 4000, refundKey: "c" })).approved, true);
  assert.equal((await bank.refund({ reference, amountMinor: 1, refundKey: "d" })).approved, false);
});

test("a refused refund is not remembered, so it can be retried with the same key", async () => {
  const bank = createMockBank();
  const { reference } = await bank.charge({ amountMinor: 100, card: CARD });
  assert.equal((await bank.refund({ reference, amountMinor: 200, refundKey: "k" })).approved, false);
  assert.equal((await bank.refund({ reference, amountMinor: 100, refundKey: "k" })).approved, true);
});

test("voided charges and invalid amounts are refused", async () => {
  const bank = createMockBank();
  const { reference } = await bank.charge({ amountMinor: 100, card: CARD });
  assert.equal((await bank.refund({ reference, amountMinor: 1.5, refundKey: "x" })).reason, "invalid_amount");
  await bank.void(reference);
  assert.equal((await bank.refund({ reference, amountMinor: 100, refundKey: "y" })).reason, "charge_voided");
});

test("a charge from before a server restart can still be refunded", async () => {
  const bank = createMockBank(); // a fresh bank has never seen this reference
  const answer = await bank.refund({ reference: "MOCK-from-yesterday", amountMinor: 5000, refundKey: "refund-9" });
  assert.equal(answer.approved, true);
});
