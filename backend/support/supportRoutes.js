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
// SCRUM-81:
//   POST /support/conversations/:id/attachments  participants: send a file (raw body,
//                                                ?fileName=&clientMessageId=&caption=)
//   GET  /support/attachments/:id                participants: download (?inline=1 shows
//                                                images and videos in the page)
//   GET  /support/conversations/:id/context      claiming agent: customer profile, cart,
//                                                orders with delivery status, wishlist
const express = require("express");
const { SupportError, SUPPORT_ERROR_STATUS, actorFrom, newGuestToken, hashGuestToken, parseId } = require("./supportRules");
const { readGuestTokenHash, setGuestCookie } = require("./guestCookie");
const { MAX_UPLOAD_BYTES, canShowInline, contentDisposition } = require("./attachmentRules");

// The whole file arrives as the request body (any Content-Type); its real type is
// checked later from its bytes. Bodies over the largest allowed size are cut off here.
const rawFile = express.raw({ type: () => true, limit: MAX_UPLOAD_BYTES });
function readFile(req, res, next) {
  rawFile(req, res, (err) => {
    if (!err) return next();
    if (err.type === "entity.too.large") {
      return res.status(413).json({
        error: { code: "FILE_TOO_LARGE", message: "The file is too large (PDF and images up to 10 MB, videos up to 50 MB)." },
      });
    }
    return next(err);
  });
}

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

  router.post(
    "/conversations/:id/attachments",
    requireActor,
    // Refuse outsiders and closed or waiting chats before reading a large body
    handle(async (req, res) => {
      await service.checkCanUpload(req.supportActor, parseId(req.params.id));
      await new Promise((resolve, reject) => readFile(req, res, (err) => (err ? reject(err) : resolve())));
      if (res.headersSent) return;
      const { message, duplicate } = await service.sendAttachment(req.supportActor, parseId(req.params.id), {
        buffer: Buffer.isBuffer(req.body) ? req.body : null,
        fileName: req.query.fileName,
        clientMessageId: req.query.clientMessageId,
        caption: req.query.caption,
      });
      res.status(duplicate ? 200 : 201).json({ message, duplicate });
    })
  );

  router.get(
    "/attachments/:id",
    requireActor,
    handle(async (req, res) => {
      const file = await service.attachmentFor(req.supportActor, parseId(req.params.id));
      const inline = req.query.inline === "1" && canShowInline(file.contentType);
      res.set({
        "Content-Type": file.contentType,
        "Content-Disposition": contentDisposition(file.fileName, inline),
        "X-Content-Type-Options": "nosniff",
        // The file can never run scripts, even if opened directly
        "Content-Security-Policy": "default-src 'none'; img-src 'self'; media-src 'self'; sandbox",
        // <img>/<video> on the frontend (another port, same site) may load it
        "Cross-Origin-Resource-Policy": "same-site",
      });
      // sendFile handles Range requests, which Safari needs to play videos
      await new Promise((resolve, reject) =>
        res.sendFile(file.path, { acceptRanges: true, cacheControl: false, etag: false, lastModified: false }, (err) =>
          err && !res.headersSent
            ? reject(err.status === 404 ? new SupportError("ATTACHMENT_NOT_FOUND", "File not found.") : err)
            : resolve()
        )
      );
    })
  );

  router.get(
    "/conversations/:id/context",
    requireActor,
    handle(async (req, res) => {
      res.json(await service.context(req.supportActor, parseId(req.params.id)));
    })
  );

  return router;
}

module.exports = { createSupportRouter, handle };
