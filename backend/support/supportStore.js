// SCRUM-80: database access for live support chat (tables: migration 20261228000001).
// Access rules live in supportRules.js and are applied by supportService.js; this file
// only reads and writes rows. Every change that two people could make at the same
// moment (opening, claiming, sending, closing) is a single conditional statement or
// runs inside a transaction that locks the conversation row.
const { ownerKey, senderRole, sendProblem, SupportError } = require("./supportRules");

const DEFAULT_PAGE = 200;

// Shared SELECT for conversations, with the names the views need
function conversationQuery(q) {
  return q("support_conversations as c")
    .leftJoin("users as cu", "cu.id", "c.customer_id")
    .leftJoin("users as ag", "ag.id", "c.agent_id")
    .select(
      "c.id",
      "c.customer_id as customerId",
      "c.guest_token_hash as guestTokenHash",
      "c.guest_name as guestName",
      "c.agent_id as agentId",
      "c.status",
      "c.opened_at as openedAt",
      "c.claimed_at as claimedAt",
      "c.closed_at as closedAt",
      "cu.name as customerName",
      "ag.name as agentName"
    );
}

async function findConversation(q, id) {
  return (await conversationQuery(q).where("c.id", id).first()) ?? null;
}

async function findOpenConversation(q, key) {
  return (await conversationQuery(q).where("c.open_owner_key", key).first()) ?? null;
}

function isDuplicateKey(err) {
  return err?.code === "ER_DUP_ENTRY" || err?.errno === 1062;
}

// Returns the person's open conversation, creating one if they have none.
// Two "start chat" clicks at the same moment: the unique open_owner_key lets one insert
// win; the other gets ER_DUP_ENTRY and simply reads the row the winner created.
async function openConversation(db, actor, { guestName = null } = {}) {
  const key = ownerKey(actor);
  if (!key) throw new SupportError("FORBIDDEN", "Only customers and guests can start a support chat.");

  const existing = await findOpenConversation(db, key);
  if (existing) return { conversation: existing, created: false };

  const row = {
    customer_id: actor.kind === "customer" ? actor.id : null,
    guest_token_hash: actor.kind === "guest" ? actor.tokenHash : null,
    guest_name: actor.kind === "guest" ? guestName : null,
    status: "waiting",
    open_owner_key: key,
  };
  try {
    const [id] = await db("support_conversations").insert(row);
    return { conversation: await findConversation(db, id), created: true };
  } catch (err) {
    if (!isDuplicateKey(err)) throw err;
    return { conversation: await findOpenConversation(db, key), created: false };
  }
}

// Waiting conversations, oldest first (the agent queue)
async function listQueue(db) {
  return conversationQuery(db)
    .where("c.status", "waiting")
    .orderBy([{ column: "c.opened_at" }, { column: "c.id" }]);
}

// Conversations an agent is handling, so the console can be rebuilt after a reload
async function listAgentConversations(db, agentId) {
  return conversationQuery(db)
    .where({ "c.agent_id": agentId, "c.status": "active" })
    .orderBy([{ column: "c.claimed_at" }, { column: "c.id" }]);
}

// One conditional UPDATE: of two agents claiming at the same moment exactly one changes
// the row (affected rows = 1); the other sees 0 and gets ALREADY_CLAIMED.
async function claimConversation(db, conversationId, agentId) {
  const changed = await db("support_conversations")
    .where({ id: conversationId, status: "waiting" })
    .update({ status: "active", agent_id: agentId, claimed_at: db.raw("CURRENT_TIMESTAMP(3)") });
  return changed === 1;
}

// Waiting or active -> closed. Clearing open_owner_key lets the person start a new chat later.
async function closeConversation(db, conversationId) {
  const changed = await db("support_conversations")
    .where({ id: conversationId })
    .whereIn("status", ["waiting", "active"])
    .update({ status: "closed", open_owner_key: null, closed_at: db.raw("CURRENT_TIMESTAMP(3)") });
  return changed === 1;
}

// Shared SELECT for messages, with the sender's display name and the attached file (SCRUM-81)
function messageQuery(q) {
  return q("support_messages as m")
    .join("support_conversations as c", "c.id", "m.conversation_id")
    .leftJoin("users as u", "u.id", "m.sender_id")
    .leftJoin("support_attachments as a", "a.message_id", "m.id")
    .select(
      "a.id as attachmentId",
      "a.file_name as attachmentFileName",
      "a.content_type as attachmentContentType",
      "a.size_bytes as attachmentSizeBytes",
      "m.id",
      "m.conversation_id as conversationId",
      "m.sender_role as senderRole",
      q.raw("COALESCE(u.name, c.guest_name, 'Guest') as senderName"),
      "m.body",
      "m.client_message_id as clientMessageId",
      "m.sent_at as sentAt"
    );
}

async function findMessage(q, id) {
  return (await messageQuery(q).where("m.id", id).first()) ?? null;
}

// Saves a message. The conversation row is locked first, so a message can never slip in
// after the conversation was closed, and two copies of the same send (same
// clientMessageId) run one after the other: the second finds the first and stores nothing.
// extra(trx, messageId) lets SCRUM-81 add an attachment row in the same transaction.
// Returns { message, duplicate } or throws a SupportError.
async function addMessage(db, { conversationId, actor, body, clientMessageId, extra }) {
  return db.transaction(async (trx) => {
    const locked = await trx("support_conversations").where({ id: conversationId }).forUpdate().first();
    if (!locked) throw new SupportError("CONVERSATION_NOT_FOUND", "Conversation not found.");
    const conversation = {
      customerId: locked.customer_id,
      guestTokenHash: locked.guest_token_hash,
      agentId: locked.agent_id,
      status: locked.status,
    };
    const problem = sendProblem(actor, conversation);
    if (problem) throw new SupportError(problem, SEND_MESSAGES[problem]);

    const role = senderRole(actor);
    const previous = await trx("support_messages")
      .where({ conversation_id: conversationId, sender_role: role, client_message_id: clientMessageId })
      .first("id");
    if (previous) return { message: await findMessage(trx, previous.id), duplicate: true };

    const [id] = await trx("support_messages").insert({
      conversation_id: conversationId,
      sender_role: role,
      sender_id: actor.kind === "guest" ? null : actor.id,
      body,
      client_message_id: clientMessageId,
    });
    if (extra) await extra(trx, id);
    return { message: await findMessage(trx, id), duplicate: false };
  });
}

const SEND_MESSAGES = {
  CONVERSATION_NOT_FOUND: "Conversation not found.",
  NOT_ACTIVE: "No agent has joined yet. Please wait a moment.",
  CONVERSATION_CLOSED: "This conversation is closed.",
};

// History in sending order. afterId lets a reconnecting client fetch only what it missed.
async function listMessages(db, conversationId, { afterId = 0, limit = DEFAULT_PAGE } = {}) {
  return messageQuery(db)
    .where("m.conversation_id", conversationId)
    .andWhere("m.id", ">", afterId)
    .orderBy("m.id")
    .limit(limit);
}

// SCRUM-81: the file row, written in the same transaction as its message
async function insertAttachment(trx, { messageId, conversationId, fileName, contentType, sizeBytes, storageKey }) {
  await trx("support_attachments").insert({
    message_id: messageId,
    conversation_id: conversationId,
    file_name: fileName,
    content_type: contentType,
    size_bytes: sizeBytes,
    storage_key: storageKey,
  });
}

async function findAttachment(db, id) {
  const row = await db("support_attachments").where({ id }).first();
  if (!row) return null;
  return {
    id: row.id,
    messageId: row.message_id,
    conversationId: row.conversation_id,
    fileName: row.file_name,
    contentType: row.content_type,
    sizeBytes: row.size_bytes,
    storageKey: row.storage_key,
  };
}

module.exports = {
  insertAttachment,
  findAttachment,
  findConversation,
  findOpenConversation,
  openConversation,
  listQueue,
  listAgentConversations,
  claimConversation,
  closeConversation,
  addMessage,
  findMessage,
  listMessages,
};
