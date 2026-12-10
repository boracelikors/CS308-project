import { useState } from 'react'
import { useWishlist } from './wishlistContext.js'
import { signInPath } from './wishlistLogic.js'

// Save / remove control for catalogue cards and the product page.
// Customers get a toggle button; guests get a sign-in link that returns to this page;
// staff accounts (who cannot buy) and cards outside the provider show nothing.
export default function SaveButton({ productId, productName, className = '' }) {
  const wishlist = useWishlist()
  const [message, setMessage] = useState({ text: '', error: false })

  if (!wishlist || wishlist.mode === 'staff') return null

  if (wishlist.mode === 'guest') {
    const here = typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search
    return (
      <a className={`save-toggle save-toggle--guest ${className}`} href={signInPath(here)}>
        <span aria-hidden="true">♡</span> Sign in to save
        <span className="sr-only"> {productName}</span>
      </a>
    )
  }

  const saved = wishlist.isSaved(productId)
  const busy = wishlist.isPending(productId)

  async function toggle() {
    setMessage({ text: '', error: false })
    const result = saved ? await wishlist.remove(productId) : await wishlist.save(productId)
    if (result.ok) setMessage({ text: saved ? 'Removed from saved products' : 'Saved', error: false })
    else if (result.message) setMessage({ text: result.message, error: true })
  }

  return (
    <div className={`save-control ${className}`}>
      <button
        type="button"
        className={`save-toggle ${saved ? 'save-toggle--saved' : ''}`}
        aria-pressed={saved}
        aria-label={saved ? `Remove ${productName} from saved products` : `Save ${productName}`}
        onClick={toggle}
        disabled={busy}
      >
        <span aria-hidden="true">{saved ? '♥' : '♡'}</span> {saved ? 'Saved' : 'Save'}
      </button>
      <p className={`save-message ${message.error ? 'save-message--error' : ''}`} role={message.error ? 'alert' : 'status'}>
        {message.text}
      </p>
    </div>
  )
}
