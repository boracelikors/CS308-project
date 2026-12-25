// Product manager catalogue endpoints. Contract: docs/sprint-4-catalogue-management.md
import { apiRequest } from '../api/request.js'

// [{ id, name, productCount }]; productCount counts products on sale
export async function fetchManagerCategories({ signal } = {}) {
  const { categories } = await apiRequest('/manager/categories', { signal })
  return categories
}

// Returns { category: { id, name }, restored }. restored: the name belonged to a removed category
export function addCategory(name) {
  return apiRequest('/manager/categories', { method: 'POST', body: { name } })
}

export function removeCategory(id) {
  return apiRequest(`/manager/categories/${id}`, { method: 'DELETE' })
}

// body: every product field of the contract. Returns the product in the GET /products/:id shape
export async function addProduct(body) {
  const { product } = await apiRequest('/manager/products', { method: 'POST', body })
  return product
}

// Takes the product off sale. Orders, invoices and reviews keep their data
export function removeProduct(id) {
  return apiRequest(`/manager/products/${id}`, { method: 'DELETE' })
}
