// Wishlist endpoints (SCRUM-65, docs/sprint-4-wishlist-api.md). The customer always comes from
// the login cookie; no user ID is ever sent. Every call answers with the whole wishlist.
import { apiRequest } from '../api/request.js'
import { normalizeWishlist } from './wishlistLogic.js'

export async function fetchWishlist(signal) {
  return normalizeWishlist(await apiRequest('/wishlist', { signal }))
}

// Both are safe to repeat: saving twice keeps one entry, removing twice is not an error
export async function saveProduct(productId) {
  return normalizeWishlist(await apiRequest(`/wishlist/items/${productId}`, { method: 'PUT' }))
}

export async function removeProduct(productId) {
  return normalizeWishlist(await apiRequest(`/wishlist/items/${productId}`, { method: 'DELETE' }))
}
