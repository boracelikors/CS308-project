// @vitest-environment jsdom
// Who can open the support agent console (SCRUM-88)
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import App from '../App.jsx'

class SilentSocket {
  static opened = 0
  constructor() { SilentSocket.opened += 1 }
  send() {}
  close() {}
}

const reply = (status, body) => Response.json(body, { status })

function mount(user) {
  window.history.replaceState(null, '', '/support')
  SilentSocket.opened = 0
  vi.stubGlobal('WebSocket', SilentSocket)
  vi.stubGlobal('fetch', vi.fn(async (url) => {
    const { pathname } = new URL(url)
    if (pathname === '/auth/me') return user ? reply(200, { user }) : reply(401, {})
    if (pathname === '/cart') return reply(200, { cart: { items: [], subtotal: '0.00', currency: null } })
    if (pathname === '/wishlist') return reply(200, { wishlist: { items: [] } })
    return reply(404, {})
  }))
  render(<App />)
}

const supportCalls = () => fetch.mock.calls.filter(([url]) => new URL(url).pathname.startsWith('/support'))

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

test('a support agent opens the console from the header link', async () => {
  mount({ id: 20, name: 'Demo Agent', role: 'support_agent' })
  expect(await screen.findByRole('heading', { name: 'Support', level: 1 })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Support' }).getAttribute('href')).toBe('/support')
})

test.each(['customer', 'sales_manager', 'product_manager'])('%s cannot open the console and never contacts support', async (role) => {
  mount({ id: 21, name: 'Someone Else', role })
  expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Support' })).toBeNull()
  expect(supportCalls()).toEqual([])
  expect(SilentSocket.opened).toBe(0)
})

test('a guest is sent to sign in and comes back to the console', async () => {
  mount(null)
  await screen.findByRole('heading', { name: 'Welcome back' })
  expect(new URLSearchParams(window.location.search).get('returnTo')).toBe('/support')
})
