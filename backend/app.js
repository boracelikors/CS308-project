// Builds the Express app. server.js starts it; database tests start it on a free port.
const express = require("express");
const cors = require("cors");
const { createSessionMiddleware } = require("./auth/session");
const { createAuthRouter } = require("./auth/authRoutes");
const { createCartRouter } = require("./cart/cartRoutes");
const { createWishlistRouter } = require("./wishlist/wishlistRoutes");
const { createCheckoutRouter } = require("./checkout/checkoutRoutes");
const { createOrderRouter, createDeliveryRouter } = require("./orders/orderRoutes");
const { createCustomerReturnRouter, createSalesReturnRouter } = require("./returns/returnRoutes");
const { sendReturnRefundEmail } = require("./returns/returnEmail");
const { createMockBank } = require("./payment/mockBank");
const { errorHandler } = require("./http/errorHandler");
const { createProductRouter, PAGINATION_HEADERS } = require("./products/productRoutes");
const { createInventoryRouter } = require("./products/inventoryRoutes");
const { createCatalogManagementRouter, createCategoryRouter } = require("./products/catalogManagementRoutes");
const { createReviewRouter, createModerationRouter } = require("./reviews/reviewRoutes");
const { createInvoiceRouter } = require("./invoices/invoiceRoutes");
const { createMailer } = require("./invoices/mailer");
const { sendInvoiceEmail } = require("./invoices/invoiceEmail");
const { createSalesRouter } = require("./discounts/discountRoutes");
const { deliverCampaignNotifications } = require("./discounts/discountNotifications");
const { createSupportService } = require("./support/supportService");
const { createSupportRouter } = require("./support/supportRoutes");
const { attachSupportSocket } = require("./support/supportSocket");
const { createFileStorage } = require("./support/attachmentStorage");

// bank defaults to the test-only mock bank; tests may pass their own bank and mailer
function createApp({
  db,
  config,
  sessionStore,
  bank = createMockBank(),
  checkoutHooks = {},
  mailer = createMailer(config.smtp),
  supportUploadDir = config.supportUploadDir,
}) {
  const app = express();

  // FRONTEND_ORIGIN may list several origins, comma-separated (Vite dev server and preview)
  const allowedOrigins = config.frontendOrigin.split(",").map((origin) => origin.trim());
  // credentials: true lets the frontend send the login cookie with fetch(..., { credentials: "include" })
  // exposedHeaders: browsers hide custom response headers from JavaScript unless they are listed here
  // Content-Disposition carries the invoice PDF file name (SCRUM-36)
  app.use(
    cors({
      origin: allowedOrigins,
      credentials: true,
      exposedHeaders: [...PAGINATION_HEADERS, "Content-Disposition"],
    })
  );
  app.use(express.json());
  // Kept in a variable: the support WebSocket reads the same login session (SCRUM-80)
  const sessionMiddleware = createSessionMiddleware({
    secret: config.sessionSecret,
    store: sessionStore,
    secureCookie: config.isProduction,
  });
  app.use(sessionMiddleware);

  // Unchanged: the server process is up
  app.get("/health", (req, res) => {
    res.json({ status: "ok" });
  });

  // Is the database reachable? Never exposes credentials.
  app.get("/health/db", async (req, res) => {
    try {
      await db.raw("SELECT 1");
      res.json({ status: "ok", database: "up" });
    } catch {
      res.status(503).json({ status: "error", database: "down" });
    }
  });

  // GET /products (search, category filter, sort, pagination) and GET /products/:id, from MySQL
  app.use("/products", createProductRouter({ db }));
  app.use("/products", createReviewRouter({ db }));
  app.use("/manager/comments", createModerationRouter({ db }));
  app.use("/manager/products", createInventoryRouter({ db }));
  // GET /categories (public); product-manager create/remove for products and categories under /manager
  app.use("/categories", createCategoryRouter({ db }));
  app.use("/manager", createCatalogManagementRouter({ db }));

  // POST /auth/register (SCRUM-22); POST /auth/login, POST /auth/logout, GET /auth/me (SCRUM-23)
  app.use("/auth", createAuthRouter({ db, secureCookie: config.isProduction }));

  // GET /cart, POST /cart/items, PUT and DELETE /cart/items/:productId (SCRUM-28)
  app.use("/cart", createCartRouter({ db }));

  // GET /wishlist, PUT and DELETE /wishlist/items/:productId (SCRUM-65)
  app.use("/wishlist", createWishlistRouter({ db }));
  // SCRUM-36: email the invoice after a new order. Runs after the response; a mail
  // problem is stored on the invoice and never reaches the customer as a failed checkout.
  // Without an SMTP server nothing is attempted: the email stays "pending", and
  // POST /orders/:id/invoice/email reports MAIL_NOT_CONFIGURED.
  const emailInvoice = (orderId) => {
    if (!mailer.configured) return;
    sendInvoiceEmail(db, mailer, orderId).catch((err) =>
      console.error(`Invoice email for order ${orderId} failed: ${err.code || err.name}`)
    );
  };

  // POST /checkout with mock (test) payment (SCRUM-34)
  app.use("/checkout", createCheckoutRouter({ db, bank, hooks: checkoutHooks, onOrderCreated: emailInvoice }));

  // GET /orders, GET /orders/:id (customers); PATCH /orders/:id/status, GET /deliveries (product managers) (SCRUM-35)
  app.use("/orders", createOrderRouter({ db, bank }));
  app.use("/orders", createCustomerReturnRouter({ db })); // POST /orders/:id/returns (SCRUM-83)
  app.use("/deliveries", createDeliveryRouter({ db }));

  // GET /orders/:id/invoice, GET /orders/:id/invoice/pdf, POST /orders/:id/invoice/email (SCRUM-36)
  app.use("/orders", createInvoiceRouter({ db, mailer }));

  // SCRUM-67: sales manager discounts. The wishlist emails a new discount queued are sent
  // after the response, like the invoice email; without SMTP they stay "pending" and the
  // sales manager screen can send them later.
  const storeUrl = allowedOrigins[0];
  const emailDiscount = (campaignId) => {
    if (!mailer.configured) return;
    deliverCampaignNotifications(db, mailer, campaignId, { storeUrl }).catch((err) =>
      console.error(`Discount emails for campaign ${campaignId} failed: ${err.code || err.name}`)
    );
  };
  // Return requests: receive, approve (stock back + mock refund + customer email), reject (SCRUM-83)
  const emailReturnRefund = (returnId) => {
    if (!mailer.configured) return;
    sendReturnRefundEmail(db, mailer, returnId).catch((err) =>
      console.error(`Refund email for return ${returnId} failed: ${err.code || err.name}`)
    );
  };
  app.use("/sales/returns", createSalesReturnRouter({ db, bank, onRefunded: emailReturnRefund }));
  app.use("/sales", createSalesRouter({ db, mailer, storeUrl, onCampaignCreated: emailDiscount }));

  // SCRUM-80: live support chat. HTTP for opening, history, queue and claiming; the
  // WebSocket for live events is attached to the HTTP server by server.js through
  // app.locals.attachSupportSocket(server), because a socket needs the server, not the app.
  // Chat files (SCRUM-81) are stored outside any public folder and served only by the support routes
  const supportService = createSupportService({ db, storage: createFileStorage(supportUploadDir) });
  app.use("/support", createSupportRouter({ service: supportService, secureCookie: config.isProduction }));
  app.locals.attachSupportSocket = (server) =>
    attachSupportSocket({ server, sessionMiddleware, service: supportService, allowedOrigins });

  // Must stay after all routes: unhandled errors become { error: { code, message } }
  app.use(errorHandler);

  return app;
}

module.exports = { createApp };