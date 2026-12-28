// SCRUM-80: pure rules for live support chat. No database, no sockets, so every rule
// here is covered by fast unit tests (test/supportRules.test.js).
const { createHash, randomBytes } = require("node:crypto");

const MAX_BODY = 1000;
const MAX_GUEST_NAME = 60;
const CLIENT_MESSAGE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const GUEST_TOKEN = /^[0-9a-f]{64}$/;

class SupportError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// HTTP status for each error code; the socket sends the same codes in an "error" event
const SUPPORT_ERROR_STATUS = {
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  CONVERSATION_NOT_FOUND: 404,
  ALREADY_CLAIMED: 409,
  NOT_WAITING: 409,
  NOT_ACTIVE: 409,
  CONVERSATION_CLOSED: 409,
  INVALID_MESSAGE: 400,
  INVALID_CLIENT_MESSAGE_ID: 400,
  VALIDATION_ERROR: 400,
  // SCRUM-81 attachments
  EMPTY_FILE: 400,
  FILE_TOO_LARGE: 413,
  UNSUPPORTED_FILE_TYPE: 415,
  ATTACHMENT_NOT_FOUND: 404,
};

// Plain text only: trimmed, 1-1000 characters (counted as characters, not bytes).
// Returns the cleaned text, or null when it is not acceptable.
function parseBody(value) {
  if (typeof value !== "string") return null;
  const body = value.trim();
  return body && [...body].length <= MAX_BODY ? body : null;
}

// Made by the client so a resend after a dropped connection is stored only once
function isValidClientMessageId(value) {
  return typeof value === "string" && CLIENT_MESSAGE_ID.test(value);
}

// Optional display name a guest may give; anything unusable becomes "Guest"
function parseGuestName(value) {
  if (typeof value !== "string") return "Guest";
  const name = value.replace(/\s+/g, " ").trim();
  if (!name) return "Guest";
  return [...name].slice(0, MAX_GUEST_NAME).join("");
}

// "12" -> 12; anything else -> null
function parseId(value) {
  const text = String(value ?? "");
  if (!/^[1-9]\d{0,9}$/.test(text)) return null;
  const id = Number(text);
  return id <= 4294967295 ? id : null;
}

function newGuestToken() {
  return randomBytes(32).toString("hex");
}

// Only a well-formed token is hashed; anything else means "no guest identity"
function hashGuestToken(token) {
  if (typeof token !== "string" || !GUEST_TOKEN.test(token)) return null;
  return createHash("sha256").update(token).digest("hex");
}

// Who is talking. Comes only from the login session or the guest cookie, never from a message.
//   { kind: "customer", id, name }   signed-in customer
//   { kind: "agent", id, name }      signed-in support agent
//   { kind: "guest", tokenHash }     guest with a valid support cookie
//   { kind: "staff", id, role }      any other staff role (no chat access)
//   null                             nobody
function actorFrom(sessionUser, guestTokenHash) {
  if (sessionUser) {
    const { id, name, role } = sessionUser;
    if (role === "customer") return { kind: "customer", id, name };
    if (role === "support_agent") return { kind: "agent", id, name };
    return { kind: "staff", id, role };
  }
  if (guestTokenHash) return { kind: "guest", tokenHash: guestTokenHash };
  return null;
}

// The key that keeps one open conversation per person (see the migration)
function ownerKey(actor) {
  if (actor?.kind === "customer") return `c:${actor.id}`;
  if (actor?.kind === "guest") return `g:${actor.tokenHash}`;
  return null;
}

// The customer or guest who opened the conversation
function isOwner(actor, conversation) {
  if (!actor || !conversation) return false;
  if (actor.kind === "customer") return conversation.customerId === actor.id;
  if (actor.kind === "guest") return conversation.guestTokenHash === actor.tokenHash;
  return false;
}

// The agent who claimed it
function isClaimingAgent(actor, conversation) {
  return actor?.kind === "agent" && conversation?.agentId != null && conversation.agentId === actor.id;
}

// Read history, receive live events, send while active, close
function isParticipant(actor, conversation) {
  return isOwner(actor, conversation) || isClaimingAgent(actor, conversation);
}

// "customer" | "guest" | "agent", stored on every message
function senderRole(actor) {
  return actor.kind === "agent" ? "agent" : actor.kind;
}

// Can this actor write a message now? Returns an error code or null.
function sendProblem(actor, conversation) {
  if (!isParticipant(actor, conversation)) return "CONVERSATION_NOT_FOUND";
  if (conversation.status === "waiting") return "NOT_ACTIVE";
  if (conversation.status === "closed") return "CONVERSATION_CLOSED";
  return null;
}

// Can this actor claim the conversation? Returns an error code or null.
function claimProblem(actor, conversation) {
  if (actor?.kind !== "agent") return "FORBIDDEN";
  if (!conversation) return "CONVERSATION_NOT_FOUND";
  if (conversation.status !== "waiting") return "ALREADY_CLAIMED";
  return null;
}

// Database rows -> what the API and socket send. Guest token hashes never leave the server.
function toConversationView(row) {
  return {
    id: row.id,
    status: row.status,
    customerType: row.customerId != null ? "customer" : "guest",
    customerName: row.customerName ?? row.guestName ?? "Guest",
    agentId: row.agentId ?? null,
    agentName: row.agentName ?? null,
    openedAt: row.openedAt,
    claimedAt: row.claimedAt ?? null,
    closedAt: row.closedAt ?? null,
  };
}

// The file of a message, if it has one (SCRUM-81). The download URL needs a participant's cookie.
function attachmentView(row) {
  if (row.attachmentId == null) return null;
  const contentType = row.attachmentContentType;
  return {
    id: row.attachmentId,
    fileName: row.attachmentFileName,
    contentType,
    kind: contentType === "application/pdf" ? "pdf" : contentType.split("/")[0],
    sizeBytes: row.attachmentSizeBytes,
    url: `/support/attachments/${row.attachmentId}`,
  };
}

function toMessageView(row) {
  return {
    id: row.id,
    conversationId: row.conversationId,
    from: row.senderRole,
    senderName: row.senderName,
    body: row.body,
    clientMessageId: row.clientMessageId,
    sentAt: row.sentAt,
    attachment: attachmentView(row),
  };
}

module.exports = {
  MAX_BODY,
  SupportError,
  SUPPORT_ERROR_STATUS,
  parseBody,
  isValidClientMessageId,
  parseGuestName,
  parseId,
  newGuestToken,
  hashGuestToken,
  actorFrom,
  ownerKey,
  isOwner,
  isClaimingAgent,
  isParticipant,
  senderRole,
  sendProblem,
  claimProblem,
  toConversationView,
  toMessageView,
};
