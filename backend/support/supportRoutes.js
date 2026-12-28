// SCRUM-80: HTTP side of live support chat. Opening, history after a reload, the agent
// queue and claiming work over plain HTTP; the WebSocket (supportSocket.js) carries the
// live events. Both use the same service, so the rules are identical.
//
//   POST /support/conversations               customer or guest: start (or resume) a chat
//   GET  /support/conversations/current       customer or guest: open chat + history, or null
//   GET  /support/conversations/:id/messages  participants: history (?after=<message id>)
//   POST /support/conversations/:id/messages  participants: send { body, clientMessageId }
//   POST /support/conversations/:id/close     participants: close
//   GET  /support/queue                       support agents: waiting chats, oldest first
//   GET  /support/agent/conversations         support agents: chats they are handling
//   POST /support/conversations/:id/claim     support agents: take a waiting chat (409 if taken)
const express = require("express");
const { SupportError, SUPPORT_ERROR_STATUS, actorFrom, newGuestToken, hashGuestToken, parseId } = require("./supportRules");
const { readGuestTokenHash, setGuestCookie } = require("./guestCookie");

// Turns SupportError into { error: { code, message } } with the right status
function handle(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      if (err instanceof SupportError) {
        return res.status(SUPPORT_ERROR_STATUS[err.code] ?? 400).json({ error: { code: err.code, message: err.message } });
      }
      return next(err);
    }
    return undefined;
  };
}

// 401 for nobody, 403 for anyone who is not a support agent
function requireAgent(req, res, next) {
  const actor = req.supportActor;
  if (!actor) return res.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Please log in." } });
  if (actor.kind !== "agent") {
    return res.status(403).json({ error: { code: "FORBIDDEN", message: "Only support agents can do this." } });
  }
  return next();
}

// 401 when there is no customer, guest cookie or agent at all
function requireActor(req, res, next) {
  if (!req.supportActor) {
    return res.status(401).json({ error: { code: "UNAUTHENTICATED", message: "Start a chat or log in first." } });
  }
  return next();
}

function createSupportRouter({ service, secureCookie = false }) {
  const router = express.Router();

  // Chats are personal: never cached by the browser or a proxy
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store");
    // Identity comes from the login session; the guest cookie counts only when nobody is logged in
    req.supportActor = actorFrom(req.session?.user, readGuestTokenHash(req.headers.cookie));
    next();
  });

  router.post(
    "/conversations",
    handle(async (req, res) => {
      let actor = req.supportActor;
      if (!actor) {
        // A new guest: give them a token so a reload brings them back to the same chat
        const token = newGuestToken();
        setGuestCookie(res, token, { secureCookie });
        actor = { kind: "guest", tokenHash: hashGuestToken(token) };
      }
      const { conversation, created } = await service.open(actor, { displayName: req.body?.displayName });
      res.status(created ? 201 : 200).json({ conversation });
    })
  );

  router.get(
    "/conversations/current",
    handle(async (req, res) => {
      const current = await service.current(req.supportActor);
      res.json(current ?? { conversation: null, messages: [] });
    })
  );

  router.get(
    "/conversations/:id/messages",
    requireActor,
    handle(async (req, res) => {
      const afterId = req.query.after === undefined ? 0 : parseId(req.query.after) ?? 0;
      res.json(await service.history(req.supportActor, parseId(req.params.id), { afterId }));
    })
  );

  router.post(
    "/conversations/:id/messages",
    requireActor,
    handle(async (req, res) => {
      const { message, duplicate } = await service.send(req.supportActor, parseId(req.params.id), {
        body: req.body?.body,
        clientMessageId: req.body?.clientMessageId,
      });
      res.status(duplicate ? 200 : 201).json({ message, duplicate });
    })
  );

  router.post(
    "/conversations/:id/close",
    requireActor,
    handle(async (req, res) => {
      res.json({ conversation: await service.close(req.supportActor, parseId(req.params.id)) });
    })
  );

  router.get(
    "/queue",
    requireAgent,
    handle(async (req, res) => {
      res.json({ waiting: await service.queue(req.supportActor) });
    })
  );

  router.get(
    "/agent/conversations",
    requireAgent,
    handle(async (req, res) => {
      res.json({ conversations: await service.agentConversations(req.supportActor) });
    })
  );

  router.post(
    "/conversations/:id/claim",
    requireAgent,
    handle(async (req, res) => {
      res.json({ conversation: await service.claim(req.supportActor, parseId(req.params.id)) });
    })
  );

  return router;
}

module.exports = { createSupportRouter, handle };
