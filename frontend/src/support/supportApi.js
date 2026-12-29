// Support chat requests used by the agent console. Contract: docs/sprint-5-support-chat-api.md
import { API_BASE_URL, apiRequest } from '../api/request.js'

// A request on a dead connection could hang for minutes. After this long it counts as
// "no answer", and the caller decides whether it is safe to try again.
const ANSWER_WITHIN = 15_000
const call = (path, options) => apiRequest(path, { signal: AbortSignal.timeout(ANSWER_WITHIN), ...options })

export async function fetchQueue() {
  return (await call('/support/queue')).waiting
}

export async function fetchMyConversations() {
  return (await call('/support/agent/conversations')).conversations
}

// { conversation, messages }: up to HISTORY_PAGE messages after the given message id
export const HISTORY_PAGE = 200
export function fetchMessages(id, after = 0) {
  return call(`/support/conversations/${id}/messages${after ? `?after=${after}` : ''}`)
}

export async function claimConversation(id) {
  return (await call(`/support/conversations/${id}/claim`, { method: 'POST' })).conversation
}

export async function sendMessage(id, { body, clientMessageId }) {
  return (await call(`/support/conversations/${id}/messages`, { method: 'POST', body: { body, clientMessageId } })).message
}

export async function closeConversation(id) {
  return (await call(`/support/conversations/${id}/close`, { method: 'POST' })).conversation
}

// The browser sends the login cookie with the socket by itself
export function openSupportSocket() {
  return new WebSocket(`${API_BASE_URL.replace(/^http/, 'ws')}/support/ws`)
}

// { customerType, customer: { profile, cart, orders, wishlist } | null }, only for the claiming agent
export function fetchCustomerContext(id, signal) {
  return apiRequest(`/support/conversations/${id}/context`, { signal })
}
