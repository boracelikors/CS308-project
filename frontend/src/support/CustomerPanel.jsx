import { useCallback } from 'react'
import { useSession } from '../auth/context.js'
import { formatDate, formatMoney } from '../format.js'
import { statusLabel } from '../orders/orderLogic.js'
import { useAccountResource } from '../orders/useAccountResource.js'
import { fetchCustomerContext } from './supportApi.js'

function Profile({ profile }) {
  return (
    <dl className="support-profile">
      <dt>Name</dt><dd>{profile.name}</dd>
      <dt>Customer ID</dt><dd>{profile.id}</dd>
      <dt>Email</dt><dd>{profile.email}</dd>
      <dt>Home address</dt><dd>{profile.homeAddress}</dd>
    </dl>
  )
}

function Orders({ orders }) {
  if (orders.length === 0) return <p>No orders yet.</p>
  return (
    <ul className="support-list">
      {orders.map((order) => (
        <li key={order.id} className="support-order">
          <h4>Order #{order.id} · {statusLabel(order.status)}</h4>
          <p className="support-meta">
            Bought {formatDate(order.createdAt)}{order.deliveredAt && ` · delivered ${formatDate(order.deliveredAt)}`}
          </p>
          <ul className="manager-items">
            {order.items.map((item) => (
              <li key={item.productId}>{item.productName} × {item.quantity} · {formatMoney(item.lineTotal, order.currency)}</li>
            ))}
          </ul>
          <p>Total {formatMoney(order.total, order.currency)}</p>
          <p className="support-meta">Delivery address: {order.deliveryAddress}</p>
        </li>
      ))}
    </ul>
  )
}

function Wishlist({ items }) {
  if (items.length === 0) return <p>No saved products.</p>
  return (
    <ul className="manager-items">
      {items.map((item) => (
        <li key={item.productId}>{item.name} · {formatMoney(item.price, item.currency)}{!item.inStock && ' · not available now'}</li>
      ))}
    </ul>
  )
}

function Cart({ cart }) {
  if (cart.items.length === 0) return <p>The cart is empty.</p>
  return (
    <>
      <ul className="manager-items">
        {cart.items.map((item) => (
          <li key={item.productId}>{item.name} × {item.quantity} · {formatMoney(item.lineTotal, item.currency)}</li>
        ))}
      </ul>
      <p>Subtotal {formatMoney(cart.subtotal, cart.currency)}</p>
    </>
  )
}

// What the agent may know about the customer of a claimed conversation. The server decides
// what is in here; card data, tax ID and passwords are never sent.
export default function CustomerPanel({ conversation }) {
  const { user } = useSession()
  const { id, customerType } = conversation
  const load = useCallback((signal) => fetchCustomerContext(id, signal), [id])
  const isGuest = customerType === 'guest'
  const { status, data, reload } = useAccountResource(isGuest ? null : `support:${user.id}:${id}`, load)

  return (
    <section className="support-customer" aria-labelledby="customer-title">
      <h2 id="customer-title">Customer</h2>
      {isGuest && <p>This is a guest. There are no account details to show.</p>}
      {!isGuest && status === 'loading' && <p role="status">Loading customer details…</p>}
      {!isGuest && status !== 'loading' && !data?.customer && <p role="alert">The customer details could not be loaded.</p>}
      {data?.customer && (
        <>
          <Profile profile={data.customer.profile} />
          <h3>Orders</h3>
          <Orders orders={data.customer.orders} />
          <h3>Wishlist</h3>
          <Wishlist items={data.customer.wishlist.items} />
          <h3>Cart</h3>
          <Cart cart={data.customer.cart} />
        </>
      )}
      {!isGuest && status !== 'loading' && <button type="button" className="button-quiet" onClick={reload}>Refresh details</button>}
    </section>
  )
}
