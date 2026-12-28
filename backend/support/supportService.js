// SCRUM-80: what a person can do in live support chat. The HTTP routes (supportRoutes.js)
// and the WebSocket (supportSocket.js) both call this service, so the rules are the same
// whichever way a request arrives. Every change is saved in MySQL first; only then are
// the connected people told about it through the hub.
const store = require("./supportStore");
const { detectFileType, sizeProblem, safeFileName } = require("./attachmentRules");
const { loadCustomerContext } = require("./customerContext");
const {
  SupportError,
  parseBody,
  isValidClientMessageId,
  parseGuestName,
  isParticipant,
  isOwner,
  isClaimingAgent,
  sendProblem,
  claimProblem,
  toConversationView,
  toMessageView,
} = require("./supportRules");

// Live connections of this server process. Each client is { actor, send(event) }.
// Events are routed by checking who may see them at the moment they are sent, so a
// reconnected socket receives events for its conversations without any extra step.
function createSupportHub() {
  const clients = new Set();
  return {
    add(client) {
      clients.add(client);
      return () => clients.delete(client);
    },
    toParticipants(conversation, event) {
      for (const c of clients) if (isParticipant(c.actor, conversation)) c.send(event);
    },
    toAgents(event) {
      for (const c of clients) if (c.actor.kind === "agent") c.send(event);
    },
    size: () => clients.size,
  };
}

function notFound() {
  return new SupportError("CONVERSATION_NOT_FOUND", "Conversation not found.");
}

const FILE_ERRORS = {
  EMPTY_FILE: "The file is empty.",
  FILE_TOO_LARGE: "The file is too large (PDF and images up to 10 MB, videos up to 50 MB).",
  UNSUPPORTED_FILE_TYPE: "Only PDF, PNG, JPEG, GIF, WebP, MP4, MOV and WebM files can be sent.",
};

// storage: attachmentStorage.createFileStorage(dir) (SCRUM-81)
function createSupportService({ db, hub = createSupportHub(), storage = null }) {
  const queueView = (rows) =>
    rows.map((row) => {
      const v = toConversationView(row);
      return { id: v.id, customerName: v.customerName, customerType: v.customerType, openedAt: v.openedAt };
    });

  async function announceQueue() {
    hub.toAgents({ type: "queue.updated", waiting: queueView(await store.listQueue(db)) });
  }

  // Someone else's conversation looks exactly like a missing one
  async function loadForParticipant(actor, conversationId) {
    const conversation = conversationId ? await store.findConversation(db, conversationId) : null;
    if (!conversation || !isParticipant(actor, conversation)) throw notFound();
    return conversation;
  }

  function requireAgent(actor) {
    if (actor?.kind !== "agent") throw new SupportError("FORBIDDEN", "Only support agents can do this.");
  }

  return {
    hub,

    // Customer or guest starts a chat (or gets back the one they already have open)
    async open(actor, { displayName } = {}) {
      if (actor?.kind !== "customer" && actor?.kind !== "guest") {
        throw new SupportError("FORBIDDEN", "Only customers and guests can start a support chat.");
      }
      const guestName = actor.kind === "guest" ? parseGuestName(displayName) : null;
      const { conversation, created } = await store.openConversation(db, actor, { guestName });
      if (created) await announceQueue();
      return { conversation: toConversationView(conversation), created };
    },

    // The customer's or guest's open conversation with its history, or null
    async current(actor) {
      if (actor?.kind !== "customer" && actor?.kind !== "guest") return null;
      const key = actor.kind === "customer" ? `c:${actor.id}` : `g:${actor.tokenHash}`;
      const conversation = await store.findOpenConversation(db, key);
      if (!conversation) return null;
      const messages = await store.listMessages(db, conversation.id);
      return { conversation: toConversationView(conversation), messages: messages.map(toMessageView) };
    },

    async conversation(actor, conversationId) {
      return toConversationView(await loadForParticipant(actor, conversationId));
    },

    async history(actor, conversationId, { afterId = 0 } = {}) {
      const conversation = await loadForParticipant(actor, conversationId);
      const messages = await store.listMessages(db, conversation.id, { afterId });
      return { conversation: toConversationView(conversation), messages: messages.map(toMessageView) };
    },

    async queue(actor) {
      requireAgent(actor);
      return queueView(await store.listQueue(db));
    },

    async agentConversations(actor) {
      requireAgent(actor);
      return (await store.listAgentConversations(db, actor.id)).map(toConversationView);
    },

    async claim(actor, conversationId) {
      requireAgent(actor);
      const before = conversationId ? await store.findConversation(db, conversationId) : null;
      const problem = claimProblem(actor, before);
      if (problem === "CONVERSATION_NOT_FOUND") throw notFound();
      if (problem) throw new SupportError(problem, "Another agent has already taken this conversation.");
      const won = await store.claimConversation(db, conversationId, actor.id);
      if (!won) throw new SupportError("ALREADY_CLAIMED", "Another agent has already taken this conversation.");

      const conversation = await store.findConversation(db, conversationId);
      const view = toConversationView(conversation);
      hub.toParticipants(conversation, {
        type: "conversation.claimed",
        conversationId: view.id,
        agentName: view.agentName,
        conversation: view,
      });
      await announceQueue();
      return view;
    },

    // extra: see supportStore.addMessage (attachments, SCRUM-81)
    async send(actor, conversationId, { body, clientMessageId }, { allowEmptyBody = false, extra } = {}) {
      if (!isValidClientMessageId(clientMessageId)) {
        throw new SupportError(
          "INVALID_CLIENT_MESSAGE_ID",
          "clientMessageId must be 1-64 letters, digits, '-' or '_'."
        );
      }
      // A text message needs a body; a file message (SCRUM-81) may come without one
      const hasBody = body !== undefined && body !== null && body !== "";
      const text = hasBody ? parseBody(body) : null;
      if ((hasBody && text === null) || (!hasBody && !allowEmptyBody)) {
        throw new SupportError("INVALID_MESSAGE", "Messages are 1-1000 characters of text.");
      }
      if (!conversationId) throw notFound();
      const { message, duplicate } = await store.addMessage(db, {
        conversationId,
        actor,
        body: text,
        clientMessageId,
        extra,
      });
      const view = toMessageView(message);
      if (!duplicate) {
        const conversation = await store.findConversation(db, conversationId);
        hub.toParticipants(conversation, { type: "message.new", message: view });
      }
      return { message: view, duplicate };
    },

    // SCRUM-81: cheap check before a large upload body is even read
    async checkCanUpload(actor, conversationId) {
      const conversation = await loadForParticipant(actor, conversationId);
      const problem = sendProblem(actor, conversation);
      if (problem) throw new SupportError(problem, problem === "NOT_ACTIVE" ? "No agent has joined yet." : "This conversation is closed.");
    },

    // SCRUM-81: a file message. The file is checked by its content, saved under a random
    // name, and its row is written in the same transaction as the message. If the
    // message turns out to be a resend, or anything fails, the saved file is removed.
    async sendAttachment(actor, conversationId, { buffer, fileName, clientMessageId, caption }) {
      const type = detectFileType(buffer);
      const sizeCode = !buffer?.length ? "EMPTY_FILE" : !type ? "UNSUPPORTED_FILE_TYPE" : sizeProblem(type, buffer.length);
      if (sizeCode) throw new SupportError(sizeCode, FILE_ERRORS[sizeCode]);
      const name = safeFileName(fileName, type);
      const storageKey = await storage.save(buffer);
      try {
        const result = await this.send(
          actor,
          conversationId,
          { body: caption, clientMessageId },
          {
            allowEmptyBody: true,
            extra: (trx, messageId) =>
              store.insertAttachment(trx, {
                messageId,
                conversationId,
                fileName: name,
                contentType: type.contentType,
                sizeBytes: buffer.length,
                storageKey,
              }),
          }
        );
        if (result.duplicate) await storage.remove(storageKey);
        return result;
      } catch (err) {
        await storage.remove(storageKey);
        throw err;
      }
    },

    // SCRUM-81: a file may only be downloaded by the two people in its conversation
    async attachmentFor(actor, attachmentId) {
      const attachment = attachmentId ? await store.findAttachment(db, attachmentId) : null;
      const conversation = attachment ? await store.findConversation(db, attachment.conversationId) : null;
      if (!attachment || !isParticipant(actor, conversation)) {
        throw new SupportError("ATTACHMENT_NOT_FOUND", "File not found.");
      }
      return { ...attachment, path: storage.fileOf(attachment.storageKey) };
    },

    // SCRUM-81: customer details for the agent who claimed the conversation. The customer
    // takes part in the chat but may not call this (403); anyone else gets "not found".
    async context(actor, conversationId) {
      const conversation = conversationId ? await store.findConversation(db, conversationId) : null;
      if (!conversation) throw notFound();
      if (isOwner(actor, conversation)) throw new SupportError("FORBIDDEN", "Only the support agent can see this.");
      if (!isClaimingAgent(actor, conversation)) throw notFound();
      if (conversation.customerId == null) return { conversationId: conversation.id, customerType: "guest", customer: null };
      return {
        conversationId: conversation.id,
        customerType: "customer",
        customer: await loadCustomerContext(db, conversation.customerId),
      };
    },

    async close(actor, conversationId) {
      const conversation = await loadForParticipant(actor, conversationId);
      if (conversation.status === "closed") return toConversationView(conversation);
      const closed = await store.closeConversation(db, conversation.id);
      const after = await store.findConversation(db, conversation.id);
      if (closed) {
        hub.toParticipants(after, { type: "conversation.closed", conversationId: after.id });
        if (conversation.status === "waiting") await announceQueue();
      }
      return toConversationView(after);
    },
  };
}

module.exports = { createSupportService, createSupportHub };
