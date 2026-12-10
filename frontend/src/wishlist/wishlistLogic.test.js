// Unit tests for the saved-products helpers. Run with: npm test
import test from 'node:test'
import assert from 'node:assert/strict'
import { availabilityOf, canBuy, normalizeWishlist, signInPath } from './wishlistLogic.js'

// One item exactly as GET /wishlist returns it (docs/sprint-4-wishlist-api.md)
const ITEM = {
  productId: 11,
  name: 'Dynamic Broadcast Microphone',
  image: 'microphone.jpg',
  price: '9990.00',
  currency: 'TRY',
  quantityInStock: 15,
  available: true,
  inStock: true,
  savedAt: '2026-12-07T15:30:00.000Z',
}

test('the API response shape is kept, with the exact price string', () => {
  const [item] = normalizeWishlist({ wishlist: { items: [ITEM] } })
  assert.deepEqual(item, ITEM)
  assert.equal(typeof item.price, 'string')
})

test('an empty wishlist is an empty list', () => {
  assert.deepEqual(normalizeWishlist({ wishlist: { items: [] } }), [])
})

test('an unexpected response is an error, not an empty list', () => {
  assert.throws(() => normalizeWishlist(null))
  assert.throws(() => normalizeWishlist({ items: [ITEM] }))
  assert.throws(() => normalizeWishlist({ wishlist: {} }))
})

test('entries without a valid product ID are dropped', () => {
  const items = normalizeWishlist({ wishlist: { items: [{ productId: 0 }, { productId: '3' }, null, ITEM] } })
  assert.deepEqual(items.map((i) => i.productId), [11])
})

test('a product taken off sale is never shown as in stock', () => {
  const [item] = normalizeWishlist({ wishlist: { items: [{ ...ITEM, available: false, inStock: true }] } })
  assert.equal(item.inStock, false)
})

test('availability: in stock with the count, out of stock, and no longer sold', () => {
  assert.deepEqual(availabilityOf(ITEM), { kind: 'in', label: 'In stock (15)' })
  assert.deepEqual(availabilityOf({ ...ITEM, quantityInStock: 0, inStock: false }), { kind: 'out', label: 'Out of stock' })
  assert.deepEqual(availabilityOf({ ...ITEM, available: false, inStock: false }), { kind: 'unavailable', label: 'No longer sold' })
})

test('only products on sale with stock can go to the cart', () => {
  assert.equal(canBuy(ITEM), true)
  assert.equal(canBuy({ ...ITEM, inStock: false }), false)
  assert.equal(canBuy({ ...ITEM, available: false, inStock: false }), false)
})

test('the sign-in link returns the guest to the same page', () => {
  assert.equal(signInPath('/products/10'), '/login?returnTo=%2Fproducts%2F10')
  assert.equal(signInPath('/?search=amp'), '/login?returnTo=%2F%3Fsearch%3Damp')
  assert.equal(signInPath('https://evil.test'), '/login?returnTo=%2F')
})
