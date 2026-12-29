// Return requests (SCRUM-83). API: docs/sprint-5-cancellations-returns-api.md
//   POST /orders/:id/returns   customer: return some or all delivered items within 30 days
// The customer ID always comes from the login session.
const express = require("express");
const { requireRole } = require("../auth/guards");
const { validateReturnRequest } = require("./returnValidation");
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

module.exports = { createCustomerReturnRouter, parseId, handle, sendReturnError, validationError };
