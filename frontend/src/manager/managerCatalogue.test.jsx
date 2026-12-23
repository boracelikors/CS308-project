// @vitest-environment jsdom
// The product manager catalogue screen in the real app, with a fake backend that follows
// docs/sprint-4-catalogue-management.md
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App.jsx'

const MANAGER = { id: 10, name: 'Demo Manager', role: 'product_manager' }

const json = (status, body) => (status === 204 ? new Response(null, { status }) : Response.json(body, { status }))
const failed = (status, code, message, extra) => json(status, { error: { code, message, ...extra } })

let backend

function createBackend(user) {
  const state = {
    categories: [{ id: 1, name: 'Speakers', productCount: 3 }, { id: 7, name: 'Turntables', productCount: 0 }],
    removed: [{ id: 5, name: 'Cables', productCount: 0 }],
    calls: [],
    next: null, // answers the next change instead of the normal rules
  }
  state.fetch = vi.fn(async (address, { method = 'GET', body } = {}) => {
    const { pathname } = new URL(address)
    if (pathname === '/auth/me') return user ? json(200, { user }) : failed(401, 'UNAUTHENTICATED', 'Sign in.')
    if (pathname === '/cart') return json(200, { cart: { items: [], subtotal: '0.00', currency: 'TRY' } })
    if (!pathname.startsWith('/manager/')) return json(200, [])

    state.calls.push(`${method} ${pathname}`)
    if (method !== 'GET' && state.next) {
      const answer = state.next
      state.next = null
      return answer()
    }
    if (pathname === '/manager/categories' && method === 'GET') return json(200, { categories: state.categories })
    if (pathname === '/manager/categories' && method === 'POST') {
      const { name } = JSON.parse(body)
      if (state.categories.some((c) => c.name === name)) return failed(409, 'CATEGORY_NAME_TAKEN', 'A category with this name already exists.', { categoryId: 1 })
      const old = state.removed.find((c) => c.name === name)
      const category = old ?? { id: 20, name, productCount: 0 }
      state.categories = [...state.categories, category]
      return json(201, { category: { id: category.id, name }, restored: Boolean(old) })
    }
    const id = Number(/^\/manager\/categories\/(\d+)$/.exec(pathname)?.[1])
    state.categories = state.categories.filter((c) => c.id !== id)
    return json(204)
  })
  return state
}

function open(user = MANAGER, path = '/manager/catalogue') {
  backend = createBackend(user)
  vi.stubGlobal('fetch', backend.fetch)
  window.history.replaceState(null, '', path)
  render(<App />)
  return userEvent.setup()
}

const changes = () => backend.calls.filter((call) => !call.startsWith('GET'))
const row = async (name) => (await screen.findByRole('heading', { name })).closest('li')

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

test.each(['customer', 'sales_manager', 'support_agent'])('%s cannot open the catalogue screen and never calls its API', async (role) => {
  open({ id: 11, name: 'Demo User', role })
  expect(await screen.findByRole('heading', { name: 'Access denied' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Catalogue' })).toBeNull()
  expect(backend.calls).toEqual([])
})

test('a guest is sent to sign in and back to the catalogue screen', async () => {
  open(null)
  await screen.findByRole('heading', { name: 'Welcome back' })
  expect(new URLSearchParams(window.location.search).get('returnTo')).toBe('/manager/catalogue')
})

test('the manager menu links to Catalogue next to the existing screens', async () => {
  const visitor = open(MANAGER, '/manager')
  const menu = await screen.findByRole('navigation', { name: 'Product manager navigation' })
  expect(within(menu).getAllByRole('link').map((link) => link.textContent))
    .toEqual(['Overview', 'Deliveries', 'Comments', 'Stock', 'Catalogue'])
  await visitor.click(within(menu).getByRole('link', { name: 'Catalogue' }))
  expect(await screen.findByRole('heading', { name: 'Catalogue' })).toBeTruthy()
})

test('adding a category trims the name, confirms it and shows it in the list', async () => {
  const visitor = open()
  await visitor.type(await screen.findByLabelText('New category name'), '  Amplifiers  ')
  await visitor.click(screen.getByRole('button', { name: 'Add category' }))
  expect(await screen.findByText(/^Amplifiers was added\./)).toBeTruthy()
  expect(await row('Amplifiers')).toBeTruthy()
  expect(screen.getByLabelText('New category name').value).toBe('')
})

test('adding the name of a removed category says it is back', async () => {
  const visitor = open()
  await visitor.type(await screen.findByLabelText('New category name'), 'Cables')
  await visitor.click(screen.getByRole('button', { name: 'Add category' }))
  expect(await screen.findByText('Cables is back in the storefront.')).toBeTruthy()
})

test('an empty name is refused without a request', async () => {
  const visitor = open()
  await visitor.type(await screen.findByLabelText('New category name'), '   ')
  await visitor.click(screen.getByRole('button', { name: 'Add category' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Enter a category name.')
  expect(changes()).toEqual([])
})

test('a name that is already used is explained next to the field and stays editable', async () => {
  const visitor = open()
  const field = await screen.findByLabelText('New category name')
  await visitor.type(field, 'Speakers')
  await visitor.click(screen.getByRole('button', { name: 'Add category' }))
  expect((await screen.findByRole('alert')).textContent).toBe('A category with this name already exists.')
  expect(field.value).toBe('Speakers')
  expect(field.getAttribute('aria-invalid')).toBe('true')
})

test('when the answer is lost, the name is kept and the list is loaded again', async () => {
  const visitor = open()
  await visitor.type(await screen.findByLabelText('New category name'), 'Amplifiers')
  await row('Speakers')
  backend.next = () => { throw new TypeError('Failed to fetch') }
  await visitor.click(screen.getByRole('button', { name: 'Add category' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Check the list below first.')
  expect(screen.getByLabelText('New category name').value).toBe('Amplifiers')
  await row('Speakers')
  expect(backend.calls.filter((call) => call === 'GET /manager/categories')).toHaveLength(2)
})

test('removing asks first: "Keep it" changes nothing, "Yes, remove" removes the category', async () => {
  const visitor = open()
  await visitor.click(within(await row('Turntables')).getByRole('button', { name: 'Remove Turntables' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Keep it' }))
  await visitor.click(screen.getByRole('button', { name: 'Keep it' }))
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove Turntables' }))
  expect(changes()).toEqual([])

  await visitor.click(screen.getByRole('button', { name: 'Remove Turntables' }))
  await visitor.click(screen.getByRole('button', { name: 'Yes, remove' }))
  const result = await screen.findByText('Turntables was removed from the storefront.')
  expect(document.activeElement.contains(result)).toBe(true)
  expect(document.activeElement).not.toBe(document.body)
  await row('Speakers')
  expect(screen.queryByRole('heading', { name: 'Turntables' })).toBeNull()
  expect(changes()).toEqual(['DELETE /manager/categories/7'])
})

test('a category with products on sale has no Remove button and says why', async () => {
  open()
  const speakers = within(await row('Speakers'))
  expect(speakers.getByText('3 products on sale')).toBeTruthy()
  expect(speakers.getByText('Remove its products before removing this category.')).toBeTruthy()
  expect(speakers.queryByRole('button')).toBeNull()
})

test('a product added in the meantime blocks the removal with its count', async () => {
  const visitor = open()
  await visitor.click(within(await row('Turntables')).getByRole('button', { name: 'Remove Turntables' }))
  backend.next = () => failed(409, 'CATEGORY_NOT_EMPTY', 'Remove or move the products in this category first.', { productCount: 1 })
  await visitor.click(screen.getByRole('button', { name: 'Yes, remove' }))
  expect((await screen.findByRole('alert')).textContent).toBe('Turntables still has 1 product on sale, so it was not removed.')
})
