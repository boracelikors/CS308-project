// @vitest-environment jsdom
// Sales manager discounts in the real app (SCRUM-67), with a fake backend that follows
// docs/sprint-4-discounts.md: role checks, the discount screen, repeated requests and
// the discounted price in the catalogue.
import { test, expect, vi, afterEach, beforeEach } from 'vitest'
import { render, screen, cleanup, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App.jsx'

const ACCOUNTS = {
  sales: { id: 5, name: 'Demo Sales Manager', role: 'sales_manager' },
  customer: { id: 1, name: 'Ayşe Demo', role: 'customer' },
  pm: { id: 9, name: 'Demo Product Manager', role: 'product_manager' },
}

function respond(status, data, headers = {}) {
  return Promise.resolve({ ok: status < 400, status, headers: new Headers(headers), json: async () => data })
}

function createBackend(user) {
  const backend = {
    session: user,
    products: [
      { id: 10, name: '10-Inch Ported Subwoofer', category: 'Subwoofers', price: '18749.90', listPrice: null, currency: 'TRY', quantityInStock: 5, discount: null, savedBy: 2 },
      { id: 11, name: 'Broadcast Microphone', category: 'Microphones', price: '9990.00', listPrice: null, currency: 'TRY', quantityInStock: 2, discount: null, savedBy: 0 },
      { id: 7, name: 'Compact Atmos Soundbar', category: 'Soundbars', price: '19992.00', listPrice: '24990.00', currency: 'TRY', quantityInStock: 0, discount: { campaignId: 1, ratePercent: 20 }, savedBy: 1 },
    ],
    campaigns: [],
    keys: new Map(), // requestKey -> campaign, like the server's unique key
    posts: [],
    failNextPost: null, // 'network' | 'server'
  }
  const forbidden = () => respond(403, { error: { code: 'FORBIDDEN', message: 'You do not have access to this resource.' } })

  backend.fetch = vi.fn((url, init = {}) => {
    const { pathname } = new URL(url)
    const method = init.method ?? 'GET'
    const me = backend.session
    if (pathname === '/auth/me') return me ? respond(200, { user: me }) : respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } })
    if (pathname === '/cart') return respond(200, { cart: { items: [], subtotal: '0.00', currency: null } })
    if (pathname === '/wishlist') return respond(200, { wishlist: { items: [] } })
    if (pathname === '/categories') return respond(200, { categories: [] })
    if (pathname === '/products') {
      const catalogue = backend.products.map(({ discount, savedBy: _savedBy, ...p }) => ({
        ...p, inStock: p.quantityInStock > 0, discountPercent: discount?.ratePercent ?? null,
      }))
      return respond(200, catalogue, { 'X-Total-Count': '3', 'X-Page': '1', 'X-Page-Size': '20', 'X-Total-Pages': '1' })
    }

    if (pathname.startsWith('/sales/')) {
      if (!me) return respond(401, { error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } })
      if (me.role !== 'sales_manager') return forbidden()
      if (pathname === '/sales/products') return respond(200, { products: backend.products })
      if (pathname === '/sales/discounts' && method === 'GET') return respond(200, { campaigns: backend.campaigns })
      if (pathname === '/sales/discounts' && method === 'POST') {
        const body = JSON.parse(init.body)
        backend.posts.push(body)
        if (backend.failNextPost === 'network') {
          backend.failNextPost = null
          applyOnServer(body) // the server applied it, but the answer never arrived
          return Promise.reject(new TypeError('Failed to fetch'))
        }
        if (backend.keys.has(body.requestKey)) {
          return respond(200, { campaign: backend.keys.get(body.requestKey), replayed: true })
        }
        return respond(201, { campaign: applyOnServer(body), replayed: false })
      }
      const end = /^\/sales\/discounts\/(\d+)\/end$/.exec(pathname)
      if (end) {
        const campaign = backend.campaigns.find((c) => c.id === Number(end[1]))
        campaign.status = 'ended'
        for (const p of backend.products) {
          if (p.discount?.campaignId === campaign.id) Object.assign(p, { price: p.listPrice, listPrice: null, discount: null })
        }
        return respond(200, { campaign })
      }
    }
    return respond(404, { error: { code: 'NOT_FOUND', message: `No fake route for ${method} ${pathname}` } })
  })

  function applyOnServer(body) {
    const id = backend.campaigns.length + 2
    const items = body.productIds.map((pid) => backend.products.find((p) => p.id === pid))
    const campaign = {
      id, ratePercent: body.rate, status: 'active',
      products: items.map((p) => ({ productId: p.id, name: p.name, listPrice: p.price, discountedPrice: '0.00' })),
      notifications: { pending: 0, sending: 0, sent: 2, failed: 0, total: 2 },
    }
    for (const p of items) Object.assign(p, { listPrice: p.price, discount: { campaignId: id, ratePercent: body.rate } })
    backend.campaigns.unshift(campaign)
    backend.keys.set(body.requestKey, campaign)
    return campaign
  }

  return backend
}

let backend
function mount(user, path = '/sales') {
  backend = createBackend(user)
  vi.stubGlobal('fetch', backend.fetch)
  window.history.replaceState(null, '', path)
  const visitor = userEvent.setup()
  render(<App />)
  return visitor
}

beforeEach(() => localStorage.clear())
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

const salesCalls = () => backend.fetch.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/sales/'))

test.each([['customer'], ['pm']])('a %s cannot open the discount screen and never calls the sales API', async (who) => {
  mount(ACCOUNTS[who])
  expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Discounts' })).toBeNull()
  expect(salesCalls()).toEqual([])
})

test('a guest is sent to sign in', async () => {
  mount(null)
  await screen.findByRole('heading', { name: 'Welcome back' })
  expect(new URLSearchParams(window.location.search).get('returnTo')).toBe('/sales')
})

test('the sales manager sees products, how many saved each one, and a live price preview', async () => {
  const visitor = mount(ACCOUNTS.sales)
  expect(await screen.findByRole('heading', { name: 'Discounts' })).toBeTruthy()
  await screen.findByLabelText('Discount (%)')
  expect(screen.getByRole('link', { name: 'Discounts' }).getAttribute('href')).toBe('/sales')

  const sub = screen.getByRole('checkbox', { name: /10-Inch Ported Subwoofer/ })
  expect(sub.closest('label').textContent).toContain('saved by 2 customers')
  // A product that already has a discount cannot be chosen again
  const soundbar = screen.getByRole('checkbox', { name: /Compact Atmos Soundbar/ })
  expect(soundbar.disabled).toBe(true)
  expect(soundbar.closest('label').textContent).toContain('already 20% off')

  await visitor.type(screen.getByLabelText('Discount (%)'), '15')
  await visitor.click(sub)
  expect(sub.closest('label').textContent).toContain('new price 15.937,42 TRY')
})

test('invalid input shows messages and sends nothing', async () => {
  const visitor = mount(ACCOUNTS.sales)
  await screen.findByLabelText('Discount (%)') // products loaded
  await visitor.click(screen.getByRole('button', { name: 'Apply discount' }))
  expect(screen.getByText('Enter a whole percent between 1 and 90.')).toBeTruthy()
  expect(screen.getByText('Choose at least one product.')).toBeTruthy()
  await visitor.type(screen.getByLabelText('Discount (%)'), '95')
  await visitor.click(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }))
  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 1 product' }))
  expect(screen.getByText('Enter a whole percent between 1 and 90.')).toBeTruthy()
  expect(backend.posts).toEqual([])
})

test('applying a discount sends the rate, the products and a request key, then lists the campaign', async () => {
  const visitor = mount(ACCOUNTS.sales)
  await screen.findByLabelText('Discount (%)') // products loaded
  await visitor.type(screen.getByLabelText('Discount (%)'), '20')
  await visitor.click(screen.getByRole('checkbox', { name: /10-Inch Ported Subwoofer/ }))
  await visitor.click(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }))
  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 2 products' }))

  expect(await screen.findByText(/Applied: discount #2, 20% off 2 products\. 2 emails for customers who saved them\./)).toBeTruthy()
  expect(backend.posts).toHaveLength(1)
  expect(backend.posts[0]).toMatchObject({ rate: 20, productIds: [10, 11] })
  expect(backend.posts[0].requestKey).toMatch(/^[0-9a-f-]{36}$/)
  const list = await screen.findByRole('heading', { name: /Discount #2 · 20% off · Active/ })
  expect(within(list.closest('li')).getByText('Emails: 2 sent (of 2).')).toBeTruthy()
  // The products now show as discounted and cannot be chosen again
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }).disabled).toBe(true))
})

test('after a lost answer, trying again repeats the same request and creates no second campaign', async () => {
  const visitor = mount(ACCOUNTS.sales)
  await screen.findByLabelText('Discount (%)') // products loaded
  await visitor.type(screen.getByLabelText('Discount (%)'), '10')
  await visitor.click(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }))
  backend.failNextPost = 'network'
  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 1 product' }))
  expect(await screen.findByText('The store could not be reached. Please try again.')).toBeTruthy()

  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 1 product' }))
  expect(await screen.findByText(/Already applied: discount #2/)).toBeTruthy()
  expect(backend.posts).toHaveLength(2)
  expect(backend.posts[1].requestKey).toBe(backend.posts[0].requestKey)
  expect(backend.campaigns).toHaveLength(1)
})

test('changing the form after a failure starts a new request with a new key', async () => {
  const visitor = mount(ACCOUNTS.sales)
  await screen.findByLabelText('Discount (%)') // products loaded
  await visitor.type(screen.getByLabelText('Discount (%)'), '10')
  await visitor.click(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }))
  backend.failNextPost = 'network'
  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 1 product' }))
  await screen.findByText('The store could not be reached. Please try again.')
  backend.campaigns.length = 0 // pretend the lost request never reached the server
  backend.products[1].discount = null
  await visitor.clear(screen.getByLabelText('Discount (%)'))
  await visitor.type(screen.getByLabelText('Discount (%)'), '12')
  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 1 product' }))
  await screen.findByText(/Applied: discount #2, 12% off/)
  expect(backend.posts[1].requestKey).not.toBe(backend.posts[0].requestKey)
})

test('ending a discount from the list restores the product for a new discount', async () => {
  const visitor = mount(ACCOUNTS.sales)
  await screen.findByLabelText('Discount (%)') // products loaded
  await visitor.type(screen.getByLabelText('Discount (%)'), '20')
  await visitor.click(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }))
  await visitor.click(screen.getByRole('button', { name: 'Apply discount to 1 product' }))
  await visitor.click(await screen.findByRole('button', { name: 'End discount #2' }))
  expect(await screen.findByRole('heading', { name: /Discount #2 · 20% off · Ended/ })).toBeTruthy()
  await waitFor(() => expect(screen.getByRole('checkbox', { name: /Broadcast Microphone/ }).disabled).toBe(false))
})

test('the catalogue shows the discounted price with the regular price struck through', async () => {
  mount(null, '/')
  const card = await screen.findByRole('article', { name: /Compact Atmos Soundbar - 19\.992 TRY, 20% off/ })
  expect(within(card).getByText('19.992')).toBeTruthy()
  expect(within(card).getByLabelText('Regular price 24.990 TRY').tagName).toBe('DEL')
  expect(within(card).getByText('−20%')).toBeTruthy()
  // A product without a discount shows only its price
  const mic = screen.getByRole('article', { name: /Broadcast Microphone/ })
  expect(within(mic).queryByText(/Regular price/)).toBeNull()
  expect(within(mic).queryByText(/−\d+%/)).toBeNull()
})
