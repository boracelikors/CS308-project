// SCRUM-81: what the support agent who claimed a conversation may see about the
// customer (R13): profile, current cart, orders with delivery status, and wishlist.
// Reuses the existing stores, so the agent sees exactly what the customer sees.
// Never included: password hash, tax ID, card digits, payment references.
const { getCart } = require("../cart/cartStore");
const { listCustomerOrders, getCustomerOrder } = require("../orders/orderStore");
const { getWishlist } = require("../wishlist/wishlistStore");

const MAX_ORDERS = 20; // newest first; enough context for a chat

// Order without payment details
function orderForAgent(order) {
  return {
    id: order.id,
    status: order.status,
    createdAt: order.createdAt,
    inTransitAt: order.inTransitAt,
    deliveredAt: order.deliveredAt,
    deliveryAddress: order.deliveryAddress,
    total: order.total,
    currency: order.currency,
    items: order.items.map((it) => ({
      productId: it.productId,
      productName: it.productName,
      productModel: it.productModel,
      unitPrice: it.unitPrice,
      quantity: it.quantity,
      lineTotal: it.lineTotal,
    })),
  };
}

async function loadCustomerContext(db, customerId) {
  const user = await db("users").where({ id: customerId, role: "customer" }).first("id", "name", "email", "home_address");
  if (!user) return null;
  const summaries = (await listCustomerOrders(db, customerId)).slice(0, MAX_ORDERS);
  const orders = [];
  for (const summary of summaries) orders.push(orderForAgent(await getCustomerOrder(db, customerId, summary.id)));
  return {
    profile: { id: user.id, name: user.name, email: user.email, homeAddress: user.home_address },
    cart: await getCart(db, customerId),
    orders,
    wishlist: await getWishlist(db, customerId),
  };
}

module.exports = { loadCustomerContext, orderForAgent, MAX_ORDERS };
