import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useCart } from '../cart/cartContext.js'
import { formatPrice } from '../utils/formatPrice.js'
import { useWishlist } from './wishlistContext.js'
import { availabilityOf, canBuy } from './wishlistLogic.js'

function imageUrl(image) {
  if (!image) return null
  return image.startsWith('http') || image.startsWith('/') ? image : `/images/${image}`
}

function SavedProduct({ item }) {
  const wishlist = useWishlist()
  const cart = useCart()
  const [message, setMessage] = useState({ text: '', error: false })
  const availability = availabilityOf(item)
  const busy = wishlist.isPending(item.productId)
  const src = imageUrl(item.image)

  async function remove() {
    setMessage({ text: '', error: false })
    const result = await wishlist.remove(item.productId)
    if (!result.ok && result.message) setMessage({ text: result.message, error: true })
  }

  async function addToCart() {
    setMessage({ text: '', error: false })
    const result = await cart.add(item.productId)
    setMessage(result.ok ? { text: 'Added to cart', error: false } : { text: result.message, error: true })
  }

  return (
    <li className={`saved-item saved-item--${availability.kind}`}>
      <Link to={`/products/${item.productId}`} className="saved-item-image" tabIndex={-1} aria-hidden="true">
        {src ? <img src={src} alt="" loading="lazy" /> : <span className="saved-item-placeholder">♪</span>}
      </Link>
      <div className="saved-item-body">
        <h2 className="saved-item-name">
          <Link to={`/products/${item.productId}`}>{item.name}</Link>
        </h2>
        <p className="saved-item-price">
          {item.price === null ? 'Price unavailable' : `${formatPrice(item.price)} ${item.currency}`}
          <span className="saved-item-price-note"> current price</span>
        </p>
        <p className={`saved-item-stock saved-item-stock--${availability.kind}`}>{availability.label}</p>
      </div>
      <div className="saved-item-actions">
        {canBuy(item) && (
          <button type="button" className="add-to-cart" onClick={addToCart} disabled={cart.status === 'loading'}>
            Add to cart
          </button>
        )}
        <button
          type="button"
          className="saved-item-remove"
          onClick={remove}
          disabled={busy}
          aria-label={`Remove ${item.name} from saved products`}
        >
          Remove
        </button>
        <p className={`save-message ${message.error ? 'save-message--error' : ''}`} role={message.error ? 'alert' : 'status'}>
          {message.text}
        </p>
      </div>
    </li>
  )
}

function Message({ title, children, live = false }) {
  return (
    <section className="saved-page" aria-labelledby="saved-title">
      <h1 id="saved-title" role={live ? 'status' : undefined}>{title}</h1>
      {children}
    </section>
  )
}

// /saved: the signed-in customer's saved products with today's price and stock
export default function WishlistPage() {
  const wishlist = useWishlist()
  const reload = wishlist?.reload
  const loadedBefore = useRef(wishlist?.status === 'ready')

  // Prices and stock may have changed since the list was loaded earlier in this visit.
  // On a fresh load the provider is already fetching, so no second request is sent.
  useEffect(() => {
    if (loadedBefore.current) reload?.({ quiet: true })
  }, [reload])

  if (!wishlist || wishlist.mode !== 'customer') {
    return (
      <Message title="Saved products are for customer accounts">
        <p>Sign in with a customer account to save products.</p>
      </Message>
    )
  }
  if (wishlist.status === 'loading' && wishlist.items.length === 0) {
    return <Message title="Loading your saved products…" live />
  }
  if (wishlist.status === 'error' && wishlist.items.length === 0) {
    return (
      <Message title="Your saved products could not be loaded">
        <p role="alert">Check your connection and try again.</p>
        <button type="button" className="checkout-submit" onClick={() => wishlist.reload()}>
          Try again
        </button>
      </Message>
    )
  }
  if (wishlist.items.length === 0) {
    return (
      <Message title="No saved products yet">
        <p>Tap ♡ Save on any product to keep it here.</p>
        <Link className="collection-link" to="/">Browse the collection</Link>
      </Message>
    )
  }

  return (
    <section className="saved-page" aria-labelledby="saved-title">
      <h1 id="saved-title">Saved products</h1>
      <p className="saved-page-note">Prices and stock are shown as they are now.</p>
      <ul className="saved-list">
        {wishlist.items.map((item) => (
          <SavedProduct key={item.productId} item={item} />
        ))}
      </ul>
    </section>
  )
}
