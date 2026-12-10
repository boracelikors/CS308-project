import { createContext, useContext } from 'react'

export const WishlistContext = createContext(null)

// Shared saved-products state for cards, the product page, the header and /saved:
// {
//   mode: 'guest' | 'customer' | 'staff',
//   status: 'loading' | 'ready' | 'error' | 'off',
//   items, count, isSaved(productId), isPending(productId),
//   save(productId), remove(productId), reload()
// }
// save and remove resolve with { ok: true } or { ok: false, message }.
// Returns null outside the provider, so a card rendered on its own simply shows no save control.
export function useWishlist() {
  return useContext(WishlistContext)
}
