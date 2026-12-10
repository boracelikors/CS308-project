import { useCallback, useEffect, useMemo, useState } from 'react'
import { WishlistContext } from './wishlistContext.js'
import { fetchWishlist, removeProduct, saveProduct } from './wishlistApi.js'

function modeOf(user) {
  if (!user) return 'guest'
  return user.role === 'customer' ? 'customer' : 'staff'
}

function messageFor(error, action) {
  if (error?.status === 404) return 'This product is no longer sold.'
  if (error?.code === 'NETWORK_ERROR') return error.message
  return action === 'save'
    ? 'The product could not be saved. Please try again.'
    : 'The product could not be removed. Please try again.'
}

// Holds one customer's saved products. App.jsx gives it key={user.id}, so signing out or
// switching accounts always starts from an empty state: one account's list is never shown to
// another. Guests and staff get mode 'guest' / 'staff' and no requests are made.
export default function WishlistProvider({ user, children }) {
  const mode = modeOf(user)
  const [status, setStatus] = useState(mode === 'customer' ? 'loading' : 'off')
  const [items, setItems] = useState([])
  const [pending, setPending] = useState(() => new Set())

  const load = useCallback(
    async ({ quiet = false } = {}) => {
      if (mode !== 'customer') return
      if (!quiet) setStatus('loading')
      try {
        setItems(await fetchWishlist())
        setStatus('ready')
      } catch {
        // A failed refresh keeps a list that is already on screen
        setStatus((current) => (quiet && current === 'ready' ? current : 'error'))
      }
    },
    [mode],
  )

  useEffect(() => {
    if (mode !== 'customer') return undefined
    const controller = new AbortController()
    fetchWishlist(controller.signal).then(
      (list) => {
        setItems(list)
        setStatus('ready')
      },
      (error) => {
        if (error?.name !== 'AbortError') setStatus('error')
      },
    )
    return () => controller.abort()
  }, [mode])

  // Save or remove; the answer is the whole updated wishlist
  const change = useCallback(
    async (productId, action) => {
      if (mode !== 'customer') return { ok: false, message: 'Sign in to save products.' }
      setPending((p) => new Set(p).add(productId))
      try {
        setItems(action === 'save' ? await saveProduct(productId) : await removeProduct(productId))
        setStatus('ready')
        return { ok: true }
      } catch (error) {
        return { ok: false, message: messageFor(error, action) }
      } finally {
        setPending((p) => {
          const next = new Set(p)
          next.delete(productId)
          return next
        })
      }
    },
    [mode],
  )

  const value = useMemo(
    () => ({
      mode,
      status,
      items,
      count: items.length,
      isSaved: (productId) => items.some((item) => item.productId === Number(productId)),
      isPending: (productId) => pending.has(Number(productId)),
      save: (productId) => change(Number(productId), 'save'),
      remove: (productId) => change(Number(productId), 'remove'),
      reload: load,
    }),
    [mode, status, items, pending, change, load],
  )

  return <WishlistContext.Provider value={value}>{children}</WishlistContext.Provider>
}
