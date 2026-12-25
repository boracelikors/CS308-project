// @vitest-environment jsdom
// The category dial on the storefront, fed by GET /categories (docs/sprint-4-catalogue-management.md)
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App.jsx'

const PRODUCT = { id: 1, categoryId: 1, category: 'Speakers', name: 'Reference Monitor', price: '1499.90', currency: 'TRY', quantityInStock: 3, inStock: true }

let backend

function open(path = '/') {
  window.history.replaceState(null, '', path)
  render(<App />)
  return userEvent.setup()
}

const productRequests = () => backend.calls.filter((url) => url.pathname === '/products')
const stationNames = () => screen.getAllByRole('radio').map((radio) => radio.closest('label').textContent)

beforeEach(() => {
  backend = { calls: [], failCategories: false, categories: [{ id: 1, name: 'Speakers' }, { id: 7, name: 'Turntables' }] }
  vi.stubGlobal('fetch', vi.fn(async (address) => {
    const url = new URL(address)
    backend.calls.push(url)
    if (url.pathname === '/categories') {
      return backend.failCategories
        ? Response.json({ error: { code: 'INTERNAL_ERROR', message: 'Server error.' } }, { status: 500 })
        : Response.json({ categories: backend.categories })
    }
    if (url.pathname === '/products') return Response.json([PRODUCT], { headers: { 'X-Total-Count': '1', 'X-Total-Pages': '1' } })
    return Response.json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } }, { status: 401 })
  }))
})

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

test('a category added on the server appears on the dial and filters the products', async () => {
  const visitor = open()
  await visitor.click(await screen.findByRole('radio', { name: 'Turntables' }))
  expect(stationNames()).toEqual(['All', 'Speakers', 'Turntables'])
  await waitFor(() => expect(productRequests().at(-1).searchParams.get('categoryId')).toBe('7'))
  expect(window.location.search).toBe('?categoryId=7')
})

test('a link to a category selects its station once the categories have loaded', async () => {
  open('/?categoryId=7')
  expect((await screen.findByRole('radio', { name: 'Turntables' })).checked).toBe(true)
  expect(screen.getByRole('radio', { name: 'All' }).checked).toBe(false)
})

test('a link to a removed category selects no station, so "All" can be chosen', async () => {
  const visitor = open('/?categoryId=99')
  await screen.findByRole('radio', { name: 'Speakers' })
  expect(screen.getAllByRole('radio').some((radio) => radio.checked)).toBe(false)
  await visitor.click(screen.getByRole('radio', { name: 'All' }))
  await waitFor(() => expect(productRequests().at(-1).searchParams.has('categoryId')).toBe(false))
})

test('products stay available when the categories fail, and Retry loads them', async () => {
  backend.failCategories = true
  const visitor = open()
  expect((await screen.findByRole('alert')).textContent).toContain('Categories could not be loaded.')
  expect(stationNames()).toEqual(['All'])
  expect(await screen.findByRole('heading', { name: /Reference Monitor/ })).toBeTruthy()

  backend.failCategories = false
  await visitor.click(screen.getByRole('button', { name: 'Retry' }))
  expect(await screen.findByRole('radio', { name: 'Turntables' })).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()
})
