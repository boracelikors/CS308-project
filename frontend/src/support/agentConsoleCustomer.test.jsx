// @vitest-environment jsdom
// Customer details next to a claimed conversation (SCRUM-88)
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import App from '../App.jsx'
import { startFakeServer } from './fakeSupportServer.js'

const ayse = {
  profile: { id: 7, name: 'Ayşe Demo', email: 'ayse@example.test', homeAddress: 'Kadıköy, İstanbul' },
  cart: { items: [{ productId: 3, name: 'Tube Microphone', quantity: 2, lineTotal: '19980.00', currency: 'TRY' }], subtotal: '19980.00', currency: 'TRY' },
  orders: [
    {
      id: 42, status: 'delivered', createdAt: '2026-12-10T09:00:00.000Z', deliveredAt: '2026-12-14T09:00:00.000Z',
      deliveryAddress: 'Kadıköy, İstanbul', total: '18749.90', currency: 'TRY',
      items: [{ productId: 10, productName: '10-Inch Ported Subwoofer', quantity: 1, lineTotal: '18749.90' }],
    },
    {
      id: 43, status: 'in_transit', createdAt: '2026-12-20T09:00:00.000Z', deliveredAt: null,
      deliveryAddress: 'Kadıköy, İstanbul', total: '9990.00', currency: 'TRY',
      items: [{ productId: 11, productName: 'Broadcast Microphone', quantity: 1, lineTotal: '9990.00' }],
    },
  ],
  wishlist: { items: [{ productId: 12, name: 'Studio Headphones', price: '24990.00', currency: 'TRY', inStock: false }] },
}

let server
beforeEach(() => {
  server = startFakeServer()
  window.history.replaceState(null, '', '/support')
})
afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

async function claim(name) {
  await userEvent.click(await screen.findByRole('button', { name: `Claim conversation with ${name}` }))
  return within(await screen.findByRole('region', { name: 'Customer' }))
}
const contextCalls = () => server.fetch.mock.calls.filter(([url]) => url.endsWith('/context')).length

test('the agent sees profile, orders with delivery status, wishlist and cart after claiming', async () => {
  server.wait(1, 'Ayşe Demo')
  server.customers[1] = ayse
  render(<App />)
  await screen.findByRole('button', { name: /^Claim conversation/ })
  expect(contextCalls()).toBe(0)
  const panel = await claim('Ayşe Demo')
  expect(await panel.findByText('ayse@example.test')).toBeTruthy()
  expect(panel.getByRole('heading', { name: 'Order #42 · Delivered' })).toBeTruthy()
  expect(panel.getByText('Bought 10 Aralık 2026 · delivered 14 Aralık 2026')).toBeTruthy()
  expect(panel.getByRole('heading', { name: 'Order #43 · In transit' })).toBeTruthy()
  expect(panel.getByText('10-Inch Ported Subwoofer × 1 · 18.749,90 TRY')).toBeTruthy()
  expect(panel.getByText('Studio Headphones · 24.990,00 TRY · not available now')).toBeTruthy()
  expect(panel.getByText('Tube Microphone × 2 · 19.980,00 TRY')).toBeTruthy()
})

test('a guest has no account details and none are requested', async () => {
  server.wait(2, 'Guest', 'guest')
  render(<App />)
  const panel = await claim('Guest')
  expect(panel.getByText('This is a guest. There are no account details to show.')).toBeTruthy()
  expect(contextCalls()).toBe(0)
})

test('changing the conversation never shows the details of the previous customer', async () => {
  server.wait(1, 'Ayşe Demo')
  server.wait(2, 'Guest', 'guest')
  server.customers[1] = ayse
  render(<App />)
  await (await claim('Ayşe Demo')).findByText('ayse@example.test')
  await claim('Guest')
  expect(screen.queryByText('ayse@example.test')).toBeNull()
})

test('a new customer without orders, wishlist or cart gets clear empty texts', async () => {
  server.wait(1, 'Ayşe Demo')
  render(<App />)
  const panel = await claim('Ayşe Demo')
  expect(await panel.findByText('No orders yet.')).toBeTruthy()
  expect(panel.getByText('No saved products.')).toBeTruthy()
  expect(panel.getByText('The cart is empty.')).toBeTruthy()
})

test('details that could not be loaded can be loaded again, and the chat keeps working', async () => {
  server.wait(1, 'Ayşe Demo')
  server.failContext = true
  render(<App />)
  const panel = await claim('Ayşe Demo')
  expect(await panel.findByText('The customer details could not be loaded.')).toBeTruthy()
  expect(screen.getByLabelText('Message to Ayşe Demo')).toBeTruthy()
  server.failContext = false
  await userEvent.click(panel.getByRole('button', { name: 'Refresh details' }))
  expect(await panel.findByText('ayse@example.test')).toBeTruthy()
})
