// SCRUM-80: unit tests for the live support chat rules (no database, no sockets)
const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../support/supportRules");
const { parseCookies, readGuestTokenHash, GUEST_COOKIE } = require("../support/guestCookie");

const customer = { kind: "customer", id: 5, name: "Ece" };
const otherCustomer = { kind: "customer", id: 6, name: "Mert" };
const agent = { kind: "agent", id: 20, name: "Ada" };
const otherAgent = { kind: "agent", id: 21, name: "Can" };
const guest = { kind: "guest", tokenHash: "a".repeat(64) };
const otherGuest = { kind: "guest", tokenHash: "b".repeat(64) };

const conv = (over = {}) => ({ id: 1, customerId: 5, guestTokenHash: null, agentId: null, status: "waiting", ...over });

test("message bodies are trimmed and must be 1-1000 characters", () => {
  assert.equal(rules.parseBody("  hello  "), "hello");
  assert.equal(rules.parseBody("x".repeat(1000)), "x".repeat(1000));
  assert.equal(rules.parseBody("x".repeat(1001)), null);
  assert.equal(rules.parseBody("   "), null);
  assert.equal(rules.parseBody(""), null);
  assert.equal(rules.parseBody(42), null);
  assert.equal(rules.parseBody(null), null);
});

test("the 1000 limit counts characters, so emoji and Turkish letters are not cut short", () => {
  assert.equal(rules.parseBody("ğ".repeat(1000)), "ğ".repeat(1000));
  assert.equal(rules.parseBody("🎧".repeat(1000)), "🎧".repeat(1000));
  assert.equal(rules.parseBody("🎧".repeat(1001)), null);
});

test("HTML is stored as plain text, unchanged (the frontend shows it as text)", () => {
  assert.equal(rules.parseBody("<b>hi</b>"), "<b>hi</b>");
});

test("clientMessageId accepts short ids made of letters, digits, - and _", () => {
  assert.equal(rules.isValidClientMessageId("msg-1_A"), true);
  assert.equal(rules.isValidClientMessageId("a".repeat(64)), true);
  assert.equal(rules.isValidClientMessageId("a".repeat(65)), false);
  assert.equal(rules.isValidClientMessageId(""), false);
  assert.equal(rules.isValidClientMessageId("has space"), false);
  assert.equal(rules.isValidClientMessageId(12), false);
});

test("guest names are cleaned up and default to Guest", () => {
  assert.equal(rules.parseGuestName("  Deniz   K. "), "Deniz K.");
  assert.equal(rules.parseGuestName(""), "Guest");
  assert.equal(rules.parseGuestName(undefined), "Guest");
  assert.equal(rules.parseGuestName({}), "Guest");
  assert.equal([...rules.parseGuestName("ş".repeat(80))].length, 60);
});

test("ids must be positive whole numbers", () => {
  assert.equal(rules.parseId("12"), 12);
  assert.equal(rules.parseId(7), 7);
  assert.equal(rules.parseId("0"), null);
  assert.equal(rules.parseId("-1"), null);
  assert.equal(rules.parseId("1.5"), null);
  assert.equal(rules.parseId("abc"), null);
  assert.equal(rules.parseId(undefined), null);
  assert.equal(rules.parseId("99999999999"), null);
});

test("guest tokens are random, 64 hex characters, and only their hash is kept", () => {
  const a = rules.newGuestToken();
  const b = rules.newGuestToken();
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, b);
  const hash = rules.hashGuestToken(a);
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.notEqual(hash, a);
  assert.equal(rules.hashGuestToken(a), hash, "same token, same hash");
});

test("malformed guest tokens give no identity", () => {
  assert.equal(rules.hashGuestToken("short"), null);
  assert.equal(rules.hashGuestToken("G".repeat(64)), null);
  assert.equal(rules.hashGuestToken(undefined), null);
});

test("identity comes from the session first, the guest cookie only when nobody is logged in", () => {
  assert.deepEqual(rules.actorFrom({ id: 5, name: "Ece", role: "customer" }, "h"), { kind: "customer", id: 5, name: "Ece" });
  assert.deepEqual(rules.actorFrom({ id: 20, name: "Ada", role: "support_agent" }, null), { kind: "agent", id: 20, name: "Ada" });
  assert.deepEqual(rules.actorFrom({ id: 3, name: "P", role: "product_manager" }, null), { kind: "staff", id: 3, role: "product_manager" });
  assert.deepEqual(rules.actorFrom(null, "h"), { kind: "guest", tokenHash: "h" });
  assert.equal(rules.actorFrom(undefined, null), null);
});

test("one open conversation per customer or guest: the owner key", () => {
  assert.equal(rules.ownerKey(customer), "c:5");
  assert.equal(rules.ownerKey(guest), `g:${"a".repeat(64)}`);
  assert.equal(rules.ownerKey(agent), null);
  assert.equal(rules.ownerKey(null), null);
});

test("only the owner and the claiming agent are participants", () => {
  const active = conv({ status: "active", agentId: 20 });
  assert.equal(rules.isParticipant(customer, active), true);
  assert.equal(rules.isParticipant(agent, active), true);
  assert.equal(rules.isParticipant(otherCustomer, active), false);
  assert.equal(rules.isParticipant(otherAgent, active), false);
  assert.equal(rules.isParticipant({ kind: "staff", id: 3, role: "product_manager" }, active), false);
  assert.equal(rules.isParticipant(null, active), false);
});

test("guests are matched by token hash, never by a customer id", () => {
  const guestConv = conv({ customerId: null, guestTokenHash: "a".repeat(64) });
  assert.equal(rules.isOwner(guest, guestConv), true);
  assert.equal(rules.isOwner(otherGuest, guestConv), false);
  assert.equal(rules.isOwner(customer, guestConv), false);
});

test("no agent is a participant of a waiting conversation", () => {
  assert.equal(rules.isClaimingAgent(agent, conv()), false);
});

test("sending: refused before an agent joins and after closing", () => {
  assert.equal(rules.sendProblem(customer, conv()), "NOT_ACTIVE");
  assert.equal(rules.sendProblem(customer, conv({ status: "active", agentId: 20 })), null);
  assert.equal(rules.sendProblem(agent, conv({ status: "active", agentId: 20 })), null);
  assert.equal(rules.sendProblem(customer, conv({ status: "closed", agentId: 20 })), "CONVERSATION_CLOSED");
  assert.equal(rules.sendProblem(otherAgent, conv({ status: "active", agentId: 20 })), "CONVERSATION_NOT_FOUND");
});

test("claiming: only agents, only waiting conversations", () => {
  assert.equal(rules.claimProblem(customer, conv()), "FORBIDDEN");
  assert.equal(rules.claimProblem(agent, null), "CONVERSATION_NOT_FOUND");
  assert.equal(rules.claimProblem(agent, conv({ status: "active", agentId: 21 })), "ALREADY_CLAIMED");
  assert.equal(rules.claimProblem(agent, conv()), null);
});

test("sender role on stored messages", () => {
  assert.equal(rules.senderRole(customer), "customer");
  assert.equal(rules.senderRole(guest), "guest");
  assert.equal(rules.senderRole(agent), "agent");
});

test("conversation views never contain the guest token hash", () => {
  const view = rules.toConversationView({ id: 1, customerId: null, guestTokenHash: "secret", guestName: "Deniz", status: "waiting", openedAt: "t" });
  assert.equal(view.customerName, "Deniz");
  assert.equal(view.customerType, "guest");
  assert.equal(JSON.stringify(view).includes("secret"), false);
});

test("every error code has an HTTP status", () => {
  for (const code of ["NOT_ACTIVE", "ALREADY_CLAIMED", "FORBIDDEN", "INVALID_MESSAGE", "CONVERSATION_NOT_FOUND"]) {
    assert.ok(rules.SUPPORT_ERROR_STATUS[code] >= 400, code);
  }
  assert.equal(rules.SUPPORT_ERROR_STATUS.ALREADY_CLAIMED, 409);
  assert.equal(rules.SUPPORT_ERROR_STATUS.CONVERSATION_NOT_FOUND, 404);
});

test("cookie header parsing skips broken parts", () => {
  assert.deepEqual(parseCookies("a=1; b=two%20words; =x; c"), { a: "1", b: "two words" });
  assert.deepEqual(parseCookies(undefined), {});
  assert.deepEqual(parseCookies("bad=%E0%A4%A"), {});
});

test("the guest cookie gives the hash of a valid token only", () => {
  const token = rules.newGuestToken();
  assert.equal(readGuestTokenHash(`dobby.sid=x; ${GUEST_COOKIE}=${token}`), rules.hashGuestToken(token));
  assert.equal(readGuestTokenHash(`${GUEST_COOKIE}=not-a-token`), null);
  assert.equal(readGuestTokenHash(""), null);
});
