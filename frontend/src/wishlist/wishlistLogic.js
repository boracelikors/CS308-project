// Pure helpers for saved products (wishlist). No React, no network: unit-tested with node --test.
// Response shape: docs/sprint-4-wishlist-api.md (SCRUM-65).

// Turns a wishlist response ({ wishlist: { items: [...] } }) into a stable list.
// Throws on any other shape, which the page shows as a failed request.
export function normalizeWishlist(data) {
  const items = data?.wishlist?.items
  if (!Array.isArray(items)) throw new Error('The saved products response has an unexpected shape.')
  return items.filter((raw) => Number.isInteger(raw?.productId) && raw.productId > 0).map(normalizeItem)
}

function normalizeItem(raw) {
  const available = raw.available !== false
  const stock = Number.isInteger(raw.quantityInStock) ? raw.quantityInStock : 0
  return {
    productId: raw.productId,
    name: raw.name || `Product #${raw.productId}`,
    image: raw.image ?? null,
    price: raw.price ?? null, // current catalogue price as an exact decimal string, e.g. "18749.90"
    currency: raw.currency || 'TRY',
    quantityInStock: stock,
    available, // false: taken off sale after it was saved
    inStock: available && stock > 0,
    savedAt: raw.savedAt ?? null,
  }
}

// What the saved-products page says about one product right now
// -> { kind: 'unavailable' | 'out' | 'in', label }
export function availabilityOf(item) {
  if (!item.available) return { kind: 'unavailable', label: 'No longer sold' }
  if (!item.inStock) return { kind: 'out', label: 'Out of stock' }
  return { kind: 'in', label: `In stock (${item.quantityInStock})` }
}

// Only products on sale with stock can go to the cart; the saved entry stays either way
export function canBuy(item) {
  return item.available && item.inStock
}

// Sign-in link that brings a guest back to the page they were on
export function signInPath(currentPath) {
  const target = typeof currentPath === 'string' && currentPath.startsWith('/') ? currentPath : '/'
  return `/login?returnTo=${encodeURIComponent(target)}`
}
