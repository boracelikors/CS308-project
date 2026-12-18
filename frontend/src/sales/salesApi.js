// Sales manager discount endpoints (SCRUM-67). Contract: docs/sprint-4-discounts.md
import { apiRequest } from '../api/request.js'

export async function fetchSalesProducts({ signal } = {}) {
  const { products } = await apiRequest('/sales/products', { signal })
  return products
}

export async function fetchCampaigns({ signal } = {}) {
  const { campaigns } = await apiRequest('/sales/discounts', { signal })
  return campaigns
}

// body: { requestKey, rate, productIds }. Returns { campaign, replayed }.
export function applyDiscount(body) {
  return apiRequest('/sales/discounts', { method: 'POST', body })
}

export async function endCampaign(id) {
  const { campaign } = await apiRequest(`/sales/discounts/${id}/end`, { method: 'POST' })
  return campaign
}

export async function sendCampaignEmails(id) {
  const { campaign } = await apiRequest(`/sales/discounts/${id}/notifications/send`, { method: 'POST' })
  return campaign
}
