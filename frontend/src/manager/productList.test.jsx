// @vitest-environment jsdom
// Taking products off sale on the manager catalogue screen, following docs/sprint-4-catalogue-management.md
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App.jsx'

const product = (id, name) => ({
  id, name, category: 'Turntables', categoryId: 7, model: `M-${id}`, serialNumber: `DEMO-${id}`,
  price: '1499.90', currency: 'TRY', quantityInStock: 5, inStock: true,
})

let backend
let visitor

beforeEach(() => {
  backend = { products: [product(15, 'Belt-Drive Turntable'), product(16, 'Direct-Drive Turntable')], deletes: [], answer: null }
  vi.stubGlobal('fetch', vi.fn(async (address, { method = 'GET' } = {}) => {
    const { pathname } = new URL(address)
    if (pathname === '/auth/me') return Response.json({ user: { id: 10, name: 'Demo Manager', role: 'product_manager' } })
    if (pathname === '/cart') return Response.json({ cart: { items: [], subtotal: '0.00', currency: 'TRY' } })
    if (pathname === '/products') return Response.json(backend.products)
    if (pathname === '/manager/categories') {
      return Response.json({ categories: [{ id: 7, name: 'Turntables', productCount: backend.products.length }] })
    }
    if (method === 'DELETE') {
      backend.deletes.push(pathname)
      if (backend.answer) return backend.answer()
      backend.products = backend.products.filter((p) => pathname !== `/manager/products/${p.id}`)
      return new Response(null, { status: 204 })
    }
    return Response.json([])
  }))
  window.history.replaceState(null, '', '/manager/catalogue')
  visitor = userEvent.setup()
  render(<App />)
})

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

const row = async (name) => within((await screen.findByRole('heading', { name })).closest('li'))
const ask = async (name) => visitor.click((await row(name)).getByRole('button', { name: `Remove ${name}` }))
const confirm = () => visitor.click(screen.getByRole('button', { name: 'Yes, remove' }))

test('each product shows what tells it apart', async () => {
  const belt = await row('Belt-Drive Turntable')
  expect(belt.getByText('Turntables, 1.499,90 TRY, 5 in stock')).toBeTruthy()
  expect(belt.getByText('Serial number DEMO-15')).toBeTruthy()
})

test('the question says that past orders stay and that there is no undo; "Keep it" removes nothing', async () => {
  await ask('Belt-Drive Turntable')
  const question = screen.getByRole('group', { name: 'Confirm removing Belt-Drive Turntable' })
  expect(question.textContent).toContain('Past orders stay as they are. This cannot be undone here')
  await visitor.click(within(question).getByRole('button', { name: 'Keep it' }))
  expect(backend.deletes).toEqual([])
})

test('removing a product updates the list and the category count, and moves focus to the result', async () => {
  await ask('Belt-Drive Turntable')
  await confirm()
  const result = await screen.findByText('Belt-Drive Turntable was removed from the storefront.')
  expect(document.activeElement.contains(result)).toBe(true)
  expect(document.activeElement).not.toBe(document.body)
  await row('Direct-Drive Turntable')
  expect(screen.queryByRole('heading', { name: 'Belt-Drive Turntable' })).toBeNull()
  expect(await screen.findByText('1 product on sale')).toBeTruthy()
  expect(backend.deletes).toEqual(['/manager/products/15'])
})

test('removing the last product makes its category removable', async () => {
  backend.products = [product(15, 'Belt-Drive Turntable')]
  await ask('Belt-Drive Turntable')
  await confirm()
  expect(await screen.findByText('No products on sale.')).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Remove Turntables' })).toBeTruthy()
})

test('a product another manager already removed is reported', async () => {
  await ask('Belt-Drive Turntable')
  backend.answer = () => Response.json({ error: { code: 'PRODUCT_NOT_FOUND', message: 'Product not found.' } }, { status: 404 })
  await confirm()
  expect((await screen.findByRole('alert')).textContent).toBe('Belt-Drive Turntable was already removed.')
})

test('after a lost answer the list is loaded again', async () => {
  await ask('Belt-Drive Turntable')
  // The server removed the product, but the answer never arrived
  backend.answer = () => { backend.products = [product(16, 'Direct-Drive Turntable')]; throw new TypeError('Failed to fetch') }
  await confirm()
  expect((await screen.findByRole('alert')).textContent).toContain('Check the list below first.')
  await waitFor(() => expect(screen.queryByRole('heading', { name: 'Belt-Drive Turntable' })).toBeNull())
})
