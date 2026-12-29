// A small support server for the component tests: the HTTP routes and live events of
// docs/sprint-5-support-chat-api.md, kept in memory.
import { vi } from 'vitest'

const AGENT = { id: 20, name: 'Demo Agent', role: 'support_agent' }
const NEW_CUSTOMER = {
  profile: { id: 7, name: 'Ayşe Demo', email: 'ayse@example.test', homeAddress: 'Kadıköy, İstanbul' },
  cart: { items: [], subtotal: '0.00', currency: null }, orders: [], wishlist: { items: [] },
}
const reply = (status, body) => Response.json(body, { status })
const refuse = (status, code, message) => reply(status, { error: { code, message } })

export function startFakeServer() {
  const server = { waiting: [], conversations: [], messages: [], customers: {}, sockets: [], failNext: null, failContext: false, nextId: 500 }

  const active = () => server.conversations.filter((c) => c.status === 'active')
  server.emit = (event) => server.sockets.at(-1).onmessage({ data: JSON.stringify(event) })
  server.wait = (id, customerName, customerType = 'customer') => {
    const conversation = { id, customerName, customerType, openedAt: '2026-12-28T09:30:00.000Z' }
    server.waiting = [...server.waiting, conversation]
    return conversation
  }
  server.write = (conversationId, values) => {
    server.nextId += 1
    const message = {
      id: server.nextId, conversationId, from: 'customer', senderName: 'Ayşe Demo', body: null,
      clientMessageId: `m${server.nextId}`, sentAt: new Date().toISOString(), attachment: null, ...values,
    }
    server.messages.push(message)
    return message
  }

  class FakeSocket {
    constructor(url) {
      this.url = url
      server.sockets.push(this)
      setTimeout(() => {
        this.onmessage({ data: JSON.stringify({ type: 'ready', role: 'agent', conversations: active() }) })
        this.onmessage({ data: JSON.stringify({ type: 'queue.updated', waiting: server.waiting }) })
      })
    }
    send() {}
    close() {}
  }

  function claim(id) {
    const found = server.waiting.find((c) => c.id === id)
    if (!found) return refuse(409, 'ALREADY_CLAIMED', 'Another agent has already taken this conversation.')
    server.waiting = server.waiting.filter((c) => c.id !== id)
    const conversation = { ...found, status: 'active', agentId: AGENT.id, agentName: AGENT.name }
    server.conversations.push(conversation)
    server.emit({ type: 'conversation.claimed', conversationId: id, agentName: AGENT.name, conversation })
    server.emit({ type: 'queue.updated', waiting: server.waiting })
    return reply(200, { conversation })
  }

  function post(id, { body, clientMessageId }) {
    const known = server.messages.find((m) => m.clientMessageId === clientMessageId)
    const message = known ?? server.write(id, { from: 'agent', senderName: AGENT.name, body, clientMessageId })
    if (!known) server.emit({ type: 'message.new', message })
    return reply(known ? 200 : 201, { message, duplicate: Boolean(known) })
  }

  server.fetch = vi.fn(async (url, init = {}) => {
    const { pathname, searchParams } = new URL(url)
    const method = init.method ?? 'GET'
    if (pathname === '/auth/me') return reply(200, { user: AGENT })
    if (pathname === '/cart') return reply(200, { cart: { items: [], subtotal: '0.00', currency: null } })
    if (pathname === '/support/queue') return reply(200, { waiting: server.waiting })
    if (pathname === '/support/agent/conversations') return reply(200, { conversations: active() })

    const [, idText, action] = /^\/support\/conversations\/(\d+)\/(\w+)$/.exec(pathname) ?? []
    const id = Number(idText)
    if (method === 'POST' && server.failNext === action) {
      server.failNext = null
      throw new TypeError('Failed to fetch')
    }
    if (action === 'claim') return claim(id)
    if (action === 'context') {
      if (server.failContext) return refuse(500, 'INTERNAL_ERROR', 'Something went wrong.')
      return reply(200, { conversationId: id, customerType: 'customer', customer: server.customers[id] ?? NEW_CUSTOMER })
    }
    if (action === 'messages' && method === 'POST') return post(id, JSON.parse(init.body))
    const conversation = server.conversations.find((c) => c.id === id)
    if (action === 'messages') {
      const after = Number(searchParams.get('after') ?? 0)
      return reply(200, { conversation, messages: server.messages.filter((m) => m.conversationId === id && m.id > after) })
    }
    if (action === 'close') {
      conversation.status = 'closed'
      server.emit({ type: 'conversation.closed', conversationId: id })
      return reply(200, { conversation })
    }
    return refuse(404, 'NOT_FOUND', `No fake route for ${method} ${pathname}`)
  })

  vi.stubGlobal('fetch', server.fetch)
  vi.stubGlobal('WebSocket', FakeSocket)
  return server
}
