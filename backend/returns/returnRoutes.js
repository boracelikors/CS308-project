// Return requests (SCRUM-83). API: docs/sprint-5-cancellations-returns-api.md
//   POST /orders/:id/returns          customer: return some or all delivered items within 30 days
//   GET  /sales/returns?status=       sales manager: return requests, newest first
//   POST /sales/returns/:id/receive   sales manager: the product is back in the store
//   POST /sales/returns/:id/approve   sales manager: stock back once, refund the paid price
//   POST /sales/returns/:id/reject    sales manager: { reason }
// The customer ID always comes from the login session.
const express = require("express");
const { requireRole } = require("../auth/guards");
const { validateReturnRequest, validateRejection } = require("./returnValidation");
const returnStore = require("./returnStore");

const { ReturnError } = returnStore;

function parseId(value) {
  return typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;
}

function sendReturnError(res, err) {
  const { fields, ...extra } = err.extra;
  const error = { code: err.code, message: err.message, ...extra };
  if (fields) error.fields = fields;
  return res.status(err.status).json({ error });
}

const validationError = (res, fields) =>
  res.status(400).json({ error: { code: "VALIDATION_ERROR", message: "Some fields are invalid.", fields } });

const handle = (run) => async (req, res, next) => {
  try {
    return await run(req, res);
  } catch (err) {
    if (err instanceof ReturnError) return sendReturnError(res, err);
    return next(err);
  }
};

function bindCustomerStore(db) {
  return { createReturn: (customerId, orderId, value) => returnStore.createReturn(db, customerId, orderId, value) };
}

// Mounted at /orders; store is injectable so the HTTP tests run without a database
function createCustomerReturnRouter({ db, store = bindCustomerStore(db) }) {
  const router = express.Router();
  router.post(
    "/:id/returns",
    requireRole("customer"),
    handle(async (req, res) => {
      const orderId = parseId(req.params.id);
      if (orderId === null) return sendReturnError(res, new ReturnError("ORDER_NOT_FOUND", 404, "Order not found."));
      const checked = validateReturnRequest(req.body);
      if (!checked.ok) return validationError(res, checked.fields);
      const { returnRequest, replayed } = await store.createReturn(req.session.user.id, orderId, checked.value);
      if (replayed) res.set("Idempotent-Replayed", "true");
      return res.status(replayed ? 200 : 201).json({ returnRequest, replayed });
    })
  );
  return router;
}

function bindSalesStore(db, bank) {
  return {
    listReturns: (filter) => returnStore.listReturns(db, filter),
    receiveReturn: (managerId, id) => returnStore.receiveReturn(db, managerId, id),
    approveReturn: (managerId, id) => returnStore.approveReturn(db, bank, managerId, id),
    rejectReturn: (managerId, id, value) => returnStore.rejectReturn(db, managerId, id, value),
  };
}

// Mounted at /sales/returns. onRefunded(returnId) runs after an approval has committed
// (used for the customer's email). store is injectable for the HTTP tests.
function createSalesReturnRouter({ db, bank, store = bindSalesStore(db, bank), onRefunded = () => {} }) {
  const router = express.Router();
  router.use(requireRole("sales_manager"));
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store"); // staff data, always fresh
    next();
  });

  router.get(
    "/",
    handle(async (req, res) => {
      const { status } = req.query;
      if (status !== undefined && !returnStore.RETURN_STATUSES.includes(status)) {
        return validationError(res, { status: `status must be one of: ${returnStore.RETURN_STATUSES.join(", ")}.` });
      }
      return res.json({ returns: await store.listReturns({ status }) });
    })
  );

  const decision = (run) =>
    handle(async (req, res) => {
      const id = parseId(req.params.id);
      if (id === null) return sendReturnError(res, new ReturnError("RETURN_NOT_FOUND", 404, "Return request not found."));
      const result = await run(req, res, id);
      if (!result) return undefined; // run already answered (validation error)
      if (result.replayed) res.set("Idempotent-Replayed", "true");
      return res.json(result);
    });

  router.post("/:id/receive", decision((req, res, id) => store.receiveReturn(req.session.user.id, id)));

  router.post(
    "/:id/approve",
    decision(async (req, res, id) => {
      const result = await store.approveReturn(req.session.user.id, id);
      onRefunded(id); // also after a replay: re-sends only if the email is still pending or failed
      return result;
    })
  );

  router.post(
    "/:id/reject",
    decision(async (req, res, id) => {
      const checked = validateRejection(req.body);
      if (!checked.ok) {
        validationError(res, checked.fields);
        return null;
      }
      return store.rejectReturn(req.session.user.id, id, checked.value);
    })
  );

  return router;
}

module.exports = { createCustomerReturnRouter, createSalesReturnRouter, parseId };
