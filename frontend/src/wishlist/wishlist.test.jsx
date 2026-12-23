// @vitest-environment jsdom
// Saved products end to end in the real app, with a fake backend that follows
// docs/sprint-4-wishlist-api.md (SCRUM-65) and keeps one list per account.
import React from 'react'
import { test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App.jsx'

const PRODUCTS = [
  { id: 10, name: '10-Inch Ported Subwoofer', model: 'SUB-10', category: 'Subwoofers', price: '18749.90', currency: 'TRY', quantityInStock: 5, inStock: true },
  { id: 11, name: 'Broadcast Microphone', model: 'MIC-1', category: 'Microphones', price: '9990.00', currency: 'TRY', quantityInStock: 2, inStock: true },
  { id: 7, name: 'Compact Atmos Soundbar', model: 'SB-3', category: 'Soundbars', price: '24990.00', currency: 'TRY', quantityInStock: 0, inStock: false },
]
const RETIRED = { id: 12, name: 'Retired Turntable', model: 'TT-0', category: 'DJ Controllers', price: '5000.00', currency: 'TRY', quantityInStock: 4 }

const ACCOUNTS = {
  'ayse@example.test': { id: 1, name: 'Ayşe Demo', role: 'customer' },
  'mert@example.test': { id: 2, name: 'Mert Demo', role: 'customer' },
  'pm@example.test': { id: 9, name: 'Demo Manager', role: 'product_manager' },
}

function respond(status, data, headers = {}) {
  return Promise.resolve({ ok: status < 400, status, headers: new Headers(headers), json: async () => data })
}

// One fake server for the whole test: the session is "the cookie", saved lists live per account
function createBackend() {
  const backend = {
    session: null,
    saved: new Map([[1, new Set()], [2, new Set()]]),
    failNext: { list: 0, save: 0 },
    saveGate: null, // a promise that holds PUT requests open, to test clicks during a slow save
    calls: [],
  }
  backend.fetch = vi.fn((url, init = {}) => {
    const { pathname } = new URL(url)
    const method = init.method ?? 'GET'
    backend.calls.push({ method, pathname, body: init.body })
    const user = backend.session

    if (pathname === '/auth/me') return user ? respond(200, { user }) : respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } })
    if (pathname === '/auth/login') {
      const account = ACCOUNTS[JSON.parse(init.body).email]
      if (!account) return respond(401, { error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } })
      backend.session = account
      return respond(200, { user: account })
    }
    if (pathname === '/auth/logout') {
      backend.session = null
      return respond(204, null)
    }
    if (pathname === '/categories') return respond(200, { categories: [] })
    if (pathname === '/products') {
      return respond(200, PRODUCTS, { 'X-Total-Count': '3', 'X-Page': '1', 'X-Page-Size': '20', 'X-Total-Pages': '1' })
    }
    const productMatch = /^\/products\/(\d+)$/.exec(pathname)
    if (productMatch) {
      const product = PRODUCTS.find((p) => p.id === Number(productMatch[1]))
      return product ? respond(200, { product }) : respond(404, { error: { code: 'PRODUCT_NOT_FOUND', message: 'Not found.' } })
    }
    if (/^\/products\/\d+\/reviews$/.test(pathname)) return respond(200, { rating: { count: 0, average: null }, comments: [] })
    if (/^\/products\/\d+\/reviews\/me$/.test(pathname)) return respond(200, { eligible: false, rating: null, comment: null })
    if (pathname === '/cart') return respond(200, { cart: { items: [], subtotal: '0.00', currency: null } })

    if (pathname === '/wishlist' || pathname.startsWith('/wishlist/')) {
      if (!user) return respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } })
      if (user.role !== 'customer') return respond(403, { error: { code: 'FORBIDDEN', message: 'Customers only.' } })
      const mine = backend.saved.get(user.id)
      // Every successful answer is the whole wishlist, newest first, with current prices
      const wishlist = () => ({
        wishlist: {
          items: [...mine].reverse().map((id) => {
            const p = id === RETIRED.id ? RETIRED : PRODUCTS.find((x) => x.id === id)
            const available = id !== RETIRED.id
            return { productId: p.id, name: p.name, image: null, price: p.price, currency: p.currency, quantityInStock: p.quantityInStock, available, inStock: available && p.quantityInStock > 0, savedAt: '2026-12-16T10:00:00.000Z' }
          }),
        },
      })
      if (pathname === '/wishlist') {
        if (backend.failNext.list > 0) {
          backend.failNext.list -= 1
          return respond(500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } })
        }
        return respond(200, wishlist())
      }
      const id = Number(pathname.split('/').pop())
      if (method === 'PUT') {
        if (backend.saveGate) {
          return backend.saveGate.then(() => {
            mine.add(id)
            return respond(200, wishlist())
          })
        }
        if (backend.failNext.save > 0) {
          backend.failNext.save -= 1
          return respond(500, { error: { code: 'INTERNAL_ERROR', message: 'Something went wrong.' } })
        }
        if (!PRODUCTS.some((p) => p.id === id)) {
          return respond(404, { error: { code: 'PRODUCT_NOT_FOUND', message: 'This product does not exist or is no longer sold.' } })
        }
        mine.add(id)
        return respond(200, wishlist())
      }
      if (method === 'DELETE') {
        mine.delete(id)
        return respond(200, wishlist())
      }
    }
    return respond(404, { error: { code: 'NOT_FOUND', message: `No fake route for ${method} ${pathname}` } })
  })
  return backend
}

let backend
beforeEach(() => {
  backend = createBackend()
  vi.stubGlobal('fetch', backend.fetch)
  localStorage.clear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Opening a URL, or "reloading the page": a fresh app that asks the server who is signed in
function openPage(path) {
  cleanup()
  window.history.pushState({}, '', path)
  return render(<App />)
}

async function signIn(email, returnTo = '/') {
  openPage(`/login?returnTo=${encodeURIComponent(returnTo)}`)
  await userEvent.type(await screen.findByLabelText('Email'), email)
  await userEvent.type(screen.getByLabelText('Password'), 'Password1')
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

const header = () => screen.getByRole('navigation', { name: 'Main navigation' })

test('guests see a sign-in path on cards that returns them to the collection', async () => {
  openPage('/')
  const links = await screen.findAllByRole('link', { name: /Sign in to save/ })
  expect(links).toHaveLength(PRODUCTS.length)
  expect(links[0].getAttribute('href')).toBe('/login?returnTo=%2F')
  expect(within(header()).queryByRole('link', { name: /Saved/ })).toBe(null)
  expect(backend.calls.some((c) => c.pathname.startsWith('/wishlist'))).toBe(false)
})

test('save, reload, sign out and in, and remove with two private accounts', async () => {
  // Ayşe saves the subwoofer from its catalogue card
  await signIn('ayse@example.test')
  const save = await screen.findByRole('button', { name: 'Save 10-Inch Ported Subwoofer' })
  expect(save.getAttribute('aria-pressed')).toBe('false')
  await userEvent.click(save)
  expect((await screen.findByRole('button', { name: 'Remove 10-Inch Ported Subwoofer from saved products' })).getAttribute('aria-pressed')).toBe('true')
  expect(within(header()).getByRole('link', { name: 'Saved (1)' })).toBeTruthy()
  // The customer comes from the session cookie only: no user ID is sent
  const put = backend.calls.find((c) => c.method === 'PUT')
  expect(put.pathname).toBe('/wishlist/items/10')
  expect(put.body).toBeUndefined()

  // The saved page shows today's price and stock
  await userEvent.click(within(header()).getByRole('link', { name: 'Saved (1)' }))
  const item = (await screen.findByRole('link', { name: '10-Inch Ported Subwoofer' })).closest('li')
  expect(within(item).getByText(/18\.749,90 TRY/)).toBeTruthy()
  expect(within(item).getByText('In stock (5)')).toBeTruthy()

  // Reload: still saved
  openPage('/saved')
  expect(await screen.findByRole('link', { name: '10-Inch Ported Subwoofer' })).toBeTruthy()

  // Sign out: the list disappears and /saved asks for a sign-in
  await userEvent.click(within(header()).getByRole('button', { name: 'Sign out' }))
  expect(await screen.findByText('Welcome back')).toBeTruthy()
  expect(screen.queryByText('10-Inch Ported Subwoofer')).toBe(null)

  // Mert never sees Ayşe's list
  await signIn('mert@example.test')
  expect(await within(header()).findByRole('link', { name: 'Saved (0)' })).toBeTruthy()
  expect((await screen.findByRole('button', { name: 'Save 10-Inch Ported Subwoofer' })).getAttribute('aria-pressed')).toBe('false')
  openPage('/saved')
  expect(await screen.findByRole('heading', { name: 'No saved products yet' })).toBeTruthy()
  await userEvent.click(within(header()).getByRole('button', { name: 'Sign out' }))
  await screen.findByText('Welcome back')

  // Ayşe signs in again: her product is still there, and she removes it
  await signIn('ayse@example.test', '/saved')
  await userEvent.click(await screen.findByRole('button', { name: 'Remove 10-Inch Ported Subwoofer from saved products' }))
  expect(await screen.findByRole('heading', { name: 'No saved products yet' })).toBeTruthy()
  expect(within(header()).getByRole('link', { name: 'Saved (0)' })).toBeTruthy()

  // Reload: still removed, and each account's server list is separate
  openPage('/saved')
  expect(await screen.findByRole('heading', { name: 'No saved products yet' })).toBeTruthy()
  expect([...backend.saved.get(1)]).toEqual([])
  expect([...backend.saved.get(2)]).toEqual([])
})

test('a failed load shows an error with a working retry', async () => {
  backend.saved.get(1).add(11)
  backend.failNext.list = 1
  await signIn('ayse@example.test', '/saved')
  expect(await screen.findByRole('heading', { name: 'Your saved products could not be loaded' })).toBeTruthy()
  await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('link', { name: 'Broadcast Microphone' })).toBeTruthy()
  expect(screen.getByText('In stock (2)')).toBeTruthy()
})

test('a failed save keeps the product unsaved and says so', async () => {
  backend.failNext.save = 1
  await signIn('ayse@example.test')
  await userEvent.click(await screen.findByRole('button', { name: 'Save Broadcast Microphone' }))
  expect((await screen.findByRole('alert')).textContent).toBe('The product could not be saved. Please try again.')
  expect(screen.getByRole('button', { name: 'Save Broadcast Microphone' }).getAttribute('aria-pressed')).toBe('false')
  expect([...backend.saved.get(1)]).toEqual([])
})

test('clicking again while a save is still running sends no second request', async () => {
  let release
  backend.saveGate = new Promise((resolve) => {
    release = resolve
  })
  await signIn('ayse@example.test')
  const save = await screen.findByRole('button', { name: 'Save Broadcast Microphone' })
  await userEvent.click(save)
  expect(save.disabled).toBe(true)
  await userEvent.click(save)
  expect(backend.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)

  release()
  expect((await screen.findByRole('button', { name: 'Remove Broadcast Microphone from saved products' })).disabled).toBe(false)
  expect(backend.calls.filter((c) => c.method === 'PUT')).toHaveLength(1)
})

test('out-of-stock and no-longer-sold products stay saved and removable, without add to cart', async () => {
  backend.saved.get(1).add(7).add(RETIRED.id)
  await signIn('ayse@example.test', '/saved')
  const soundbar = (await screen.findByRole('link', { name: 'Compact Atmos Soundbar' })).closest('li')
  const retired = screen.getByRole('link', { name: 'Retired Turntable' }).closest('li')
  expect(within(soundbar).getByText('Out of stock')).toBeTruthy()
  expect(within(retired).getByText('No longer sold')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add to cart' })).toBe(null)

  await userEvent.click(within(retired).getByRole('button', { name: 'Remove Retired Turntable from saved products' }))
  expect(await screen.findByRole('link', { name: 'Compact Atmos Soundbar' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Retired Turntable' })).toBe(null)
  expect([...backend.saved.get(1)]).toEqual([7])
})

test('the product page has the same save control', async () => {
  await signIn('ayse@example.test', '/products/10')
  await userEvent.click(await screen.findByRole('button', { name: 'Save 10-Inch Ported Subwoofer' }))
  expect((await screen.findByRole('button', { name: 'Remove 10-Inch Ported Subwoofer from saved products' })).getAttribute('aria-pressed')).toBe('true')
  expect([...backend.saved.get(1)]).toEqual([10])
})

test('guests on the product page get a sign-in link back to that product', async () => {
  openPage('/products/10')
  const link = await screen.findByRole('link', { name: /Sign in to save/ })
  expect(link.getAttribute('href')).toBe('/login?returnTo=%2Fproducts%2F10')
})

test('staff accounts see no save controls and no saved link', async () => {
  await signIn('pm@example.test')
  await screen.findByRole('link', { name: 'Product manager' })
  await screen.findAllByRole('button', { name: /Add .* to cart|is out of stock/ })
  expect(screen.queryByRole('button', { name: /^Save / })).toBe(null)
  expect(screen.queryByRole('link', { name: /Sign in to save/ })).toBe(null)
  expect(within(header()).queryByRole('link', { name: /Saved/ })).toBe(null)
  expect(backend.calls.some((c) => c.pathname.startsWith('/wishlist'))).toBe(false)
})
