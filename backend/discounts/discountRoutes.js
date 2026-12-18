// Sales manager discounts (SCRUM-67, R11). Mounted at /sales. Contract: docs/sprint-4-discounts.md
//   GET  /sales/products                           products on sale, current/regular price, how many saved each
//   GET  /sales/discounts                          recent campaigns with their email counts
//   POST /sales/discounts                          { requestKey, rate, productIds } -> apply a discount
//   POST /sales/discounts/:id/end                  end a campaign: regular prices come back
//   POST /sales/discounts/:id/notifications/send   send waiting or failed emails again
// The role is enforced here on the server: 401 for guests, 403 for every role except
// sales_manager. Hiding the screen in the frontend is only a convenience.
const express = require("express");
const { requireRole } = require("../auth/guards");
const { parsePositiveInt } = require("../products/productQuery");
const { validateDiscountRequest } = require("./discountRules");
const discountStore = require("./discountStore");
const { deliverCampaignNotifications } = require("./discountNotifications");

const { DiscountError } = discountStore;

function sendDiscountError(res, err) {
  return res.status(err.status).json({ error: { code: err.code, message: err.message, ...err.extra } });
}

const campaignNotFound = () => new DiscountError("CAMPAIGN_NOT_FOUND", 404, "Discount not found.");

// Known discount errors become their status; anything else goes to errorHandler (500)
const handle = (run) => async (req, res, next) => {
  try {
    return await run(req, res);
  } catch (err) {
    if (err instanceof DiscountError) return sendDiscountError(res, err);
    return next(err);
  }
};

// store and onCampaignCreated are injectable so the HTTP tests run without a database or mail
function createSalesRouter({ db, mailer, storeUrl, store = bindStore(db, mailer, storeUrl), onCampaignCreated = () => {} }) {
  const router = express.Router();
  router.use(requireRole("sales_manager"));
  router.use((req, res, next) => {
    res.set("Cache-Control", "no-store"); // staff data, always fresh
    next();
  });

  router.get(
    "/products",
    handle(async (req, res) => res.json({ products: await store.listSalesProducts() }))
  );

  router.get(
    "/discounts",
    handle(async (req, res) => res.json({ campaigns: await store.listCampaigns() }))
  );

  router.post(
    "/discounts",
    handle(async (req, res) => {
      const checked = validateDiscountRequest(req.body);
      if (!checked.ok) {
        return res.status(400).json({
          error: { code: "VALIDATION_ERROR", message: "Some fields are invalid.", fields: checked.fields },
        });
      }
      const { campaign, replayed } = await store.createCampaign(req.session.user.id, checked.value);
      // A repeated request answers with the first campaign and queues nothing new
      if (replayed) return res.status(200).json({ campaign, replayed: true });
      onCampaignCreated(campaign.id);
      return res.status(201).json({ campaign, replayed: false });
    })
  );

  router.post(
    "/discounts/:id/end",
    handle(async (req, res) => {
      const id = parsePositiveInt(req.params.id);
      if (id === null) throw campaignNotFound();
      return res.json({ campaign: await store.endCampaign(id) });
    })
  );

  // Safe to call repeatedly: an email that was already sent is never sent again
  router.post(
    "/discounts/:id/notifications/send",
    handle(async (req, res) => {
      const id = parsePositiveInt(req.params.id);
      if (id === null) throw campaignNotFound();
      if (!store.mailConfigured()) {
        return res.status(503).json({
          error: { code: "MAIL_NOT_CONFIGURED", message: "Email is not set up on the server (SMTP_HOST is empty)." },
        });
      }
      const campaign = await store.sendNotifications(id);
      if (!campaign) throw campaignNotFound();
      return res.json({ campaign });
    })
  );

  return router;
}

function bindStore(db, mailer, storeUrl) {
  return {
    listSalesProducts: () => discountStore.listSalesProducts(db),
    listCampaigns: () => discountStore.listCampaigns(db),
    createCampaign: (managerId, value) => discountStore.createCampaign(db, managerId, value),
    endCampaign: (id) => discountStore.endCampaign(db, id),
    mailConfigured: () => mailer.configured,
    sendNotifications: async (id) => {
      if (!(await discountStore.campaignView(db, id))) return null;
      await deliverCampaignNotifications(db, mailer, id, { storeUrl });
      return discountStore.campaignView(db, id);
    },
  };
}

module.exports = { createSalesRouter };
