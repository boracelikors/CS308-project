// @vitest-environment jsdom
// Adding a product on the manager catalogue screen, following docs/sprint-4-catalogue-management.md
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import App from '../App.jsx'

const failed = (status, code, message, extra) => Response.json({ error: { code, message, ...extra } }, { status })

let backend
let visitor

beforeEach(async () => {
  backend = { posts: [], categoryLoads: 0, productLoads: 0, answer: null }
  vi.stubGlobal('fetch', vi.fn(async (address, { method = 'GET', body } = {}) => {
    const { pathname } = new URL(address)
    if (pathname === '/auth/me') return Response.json({ user: { id: 10, name: 'Demo Manager', role: 'product_manager' } })
    if (pathname === '/cart') return Response.json({ cart: { items: [], subtotal: '0.00', currency: 'TRY' } })
    if (pathname === '/manager/categories') {
      backend.categoryLoads += 1
      return Response.json({ categories: [{ id: 1, name: 'Speakers', productCount: 3 }, { id: 7, name: 'Turntables', productCount: 0 }] })
    }
    if (pathname === '/manager/products' && method === 'POST') {
      backend.posts.push(JSON.parse(body))
      return backend.answer ? backend.answer() : Response.json({ product: { id: 42, ...JSON.parse(body) } }, { status: 201 })
    }
    if (pathname === '/products') backend.productLoads += 1
    return Response.json([])
  }))
  window.history.replaceState(null, '', '/manager/catalogue')
  visitor = userEvent.setup()
  render(<App />)
  await screen.findByRole('option', { name: 'Turntables' })
})

afterEach(() => {
  cleanup()
  window.history.replaceState(null, '', '/')
  vi.unstubAllGlobals()
})

const field = (label) => screen.getByLabelText(label)
const submit = () => visitor.click(screen.getByRole('button', { name: 'Add product' }))

async function fill() {
  for (const [label, value] of [
    ['Product name', 'Belt-Drive Turntable'], ['Model', 'TT-1'], ['Serial number', 'DEMO-TT-0001'], ['Distributor', 'Demo Audio'],
    ['Price (TRY)', '1499,90'], ['Stock', '5'], ['Warranty', '2 years'], ['Description', 'Acrylic platter.'],
  ]) {
    await visitor.click(field(label))
    await visitor.paste(value)
  }
  await visitor.selectOptions(field('Category'), 'Turntables')
  await visitor.selectOptions(field('Picture'), 'speaker')
}

test('a complete form adds the product, links to it and is ready for the next one', async () => {
  await fill()
  expect(screen.getByAltText('Preview: speaker').getAttribute('src')).toBe('/images/speaker.jpg')
  const before = backend.productLoads
  await submit()
  expect((await screen.findByRole('link', { name: 'See it in the storefront' })).getAttribute('href')).toBe('/products/42')
  expect(backend.posts).toEqual([{
    name: 'Belt-Drive Turntable', categoryId: 7, model: 'TT-1', serialNumber: 'DEMO-TT-0001', description: 'Acrylic platter.',
    price: '1499.90', quantityInStock: 5, warrantyStatus: '2 years', distributor: 'Demo Audio', image: 'speaker.jpg',
  }])
  expect(field('Product name').value).toBe('')
  // The product list and the product count of the category changed
  await waitFor(() => expect([backend.categoryLoads, backend.productLoads]).toEqual([2, before + 1]))
})

test('an empty form is refused without a request and focus moves to the first field', async () => {
  await submit()
  expect(screen.getByRole('alert').textContent).toBe('10 fields need your attention.')
  expect(document.activeElement).toBe(field('Product name'))
  expect(field('Stock').getAttribute('aria-invalid')).toBe('true')
  expect(backend.posts).toEqual([])
})

test('correcting a field clears only its own error and keeps the focus there', async () => {
  await submit()
  await visitor.type(field('Model'), 'TT')
  expect(document.activeElement).toBe(field('Model'))
  expect(field('Model').value).toBe('TT')
  expect(field('Model').getAttribute('aria-invalid')).toBe('false')
  expect(screen.getByRole('alert').textContent).toBe('9 fields need your attention.')
})

test('a used serial number is explained at its field and nothing typed is lost', async () => {
  backend.answer = () => failed(409, 'SERIAL_NUMBER_TAKEN', 'Another product already uses this serial number.')
  await fill()
  await submit()
  expect(await screen.findByText(/Removed products keep theirs\./)).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(field('Serial number')))
  expect(field('Product name').value).toBe('Belt-Drive Turntable')
})

test('a category removed in the meantime is reported and the choices are loaded again', async () => {
  backend.answer = () => failed(400, 'VALIDATION_ERROR', 'Some fields are invalid.', { fields: { categoryId: 'Choose an existing category.' } })
  await fill()
  await submit()
  expect(await screen.findByText('Choose an existing category.')).toBeTruthy()
  await waitFor(() => expect(backend.categoryLoads).toBe(2))
})

test('a lost answer keeps the form and says that sending it again is safe', async () => {
  backend.answer = () => { throw new TypeError('Failed to fetch') }
  await fill()
  await submit()
  expect((await screen.findByRole('alert')).textContent).toContain('it cannot be added twice')
  expect(field('Serial number').value).toBe('DEMO-TT-0001')
})
