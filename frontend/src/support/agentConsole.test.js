// The live connection of the agent console with a fake server and a fake clock
import { afterEach, beforeEach, describe, it, mock } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError } from '../api/request.js'
import { createAgentConsole } from './agentConsole.js'
import { outboxOf, threadOf } from './consoleState.js'

const ayse = { id: 1, customerName: 'Ayşe', status: 'active' }
const lost = () => new ApiError('NETWORK_ERROR', 'The store could not be reached. Please try again.')
const refused = (status, code) => new ApiError(code, 'Refused.', { status })
const settle = async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve() }

function setup() {
  const sockets = []
  const server = {
    queue: [], mine: [], messages: [], nextId: 100, posts: [],
    fail: {}, // method name -> errors to throw, first one first
  }
  const answer = (name, make) => async (...args) => {
    const error = server.fail[name]?.shift()
    if (error) throw error
    return make(...args)
  }
  const api = {
    fetchQueue: mock.fn(answer('fetchQueue', () => server.queue)),
    fetchMyConversations: answer('fetchMyConversations', () => server.mine),
    fetchMessages: mock.fn(answer('fetchMessages', (id, after) => ({
      conversation: server.mine.find((c) => c.id === id) ?? { ...ayse, id, status: 'closed' },
      messages: server.messages.filter((m) => m.conversationId === id && m.id > after).slice(0, 200),
    }))),
    claimConversation: answer('claimConversation', (id) => {
      server.mine.push({ ...ayse, id })
      return { ...ayse, id }
    }),
    closeConversation: answer('closeConversation', (id) => ({ ...ayse, id, status: 'closed' })),
    async sendMessage(id, { body, clientMessageId }) {
      server.posts.push(clientMessageId)
      const error = server.fail.sendMessage?.shift()
      if (error && !error.stored) throw error
      const stored = server.messages.find((m) => m.clientMessageId === clientMessageId)
        ?? { id: (server.nextId += 1), conversationId: id, from: 'agent', body, clientMessageId }
      if (!server.messages.includes(stored)) server.messages.push(stored)
      if (error) throw error
      return stored
    },
  }
  let made = 0
  const agent = createAgentConsole({
    api,
    newId: () => `key-${(made += 1)}`,
    openSocket() {
      const socket = { sent: [], closed: false, send: (text) => socket.sent.push(JSON.parse(text)), close: () => { socket.closed = true } }
      sockets.push(socket)
      return socket
    },
  })
  const emit = (event, socket = sockets.at(-1)) => socket.onmessage({ data: JSON.stringify(event) })
  return {
    agent, api, server, sockets, emit,
    state: () => agent.getState(),
    async goLive() {
      emit({ type: 'ready', role: 'agent', conversations: server.mine })
      emit({ type: 'queue.updated', waiting: server.queue })
      await settle()
    },
    async pass(ms) {
      mock.timers.tick(ms)
      await settle()
    },
  }
}

const customerSays = (id, body = `Text ${id}`) => ({ id, conversationId: 1, from: 'customer', clientMessageId: `c${id}`, body })
const bodies = (t) => threadOf(t.state(), 1).messages.map((m) => m.body)

beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }))
afterEach(() => mock.timers.reset())

describe('connecting', () => {
  it('shows the queue and the history of the conversations the agent already has', async () => {
    const t = setup()
    t.server.mine = [ayse]
    t.server.queue = [{ id: 2, customerName: 'Mehmet' }]
    t.server.messages = [customerSays(1), customerSays(2)]
    t.agent.start()
    assert.equal(t.state().connection, 'connecting')
    await t.goLive()
    assert.equal(t.state().connection, 'live')
    assert.deepEqual(t.state().waiting, t.server.queue)
    assert.deepEqual(bodies(t), ['Text 1', 'Text 2'])
  })

  it('loads a long history page by page', async () => {
    const t = setup()
    t.server.mine = [ayse]
    t.server.messages = Array.from({ length: 450 }, (_, i) => customerSays(i + 1))
    t.agent.start()
    await t.goLive()
    await settle()
    assert.equal(threadOf(t.state(), 1).messages.length, 450)
    assert.deepEqual(t.api.fetchMessages.mock.calls.map((c) => c.arguments[1]), [0, 200, 400])
  })

  it('says so when a history cannot be loaded, and loads it on the next try', async () => {
    const t = setup()
    t.server.mine = [ayse]
    t.server.messages = [customerSays(1)]
    t.server.fail.fetchMessages = [lost()]
    t.agent.start()
    await t.goLive()
    assert.equal(threadOf(t.state(), 1).failed, true)
    await t.agent.loadMessages(1)
    assert.equal(threadOf(t.state(), 1).failed, false)
    assert.deepEqual(bodies(t), ['Text 1'])
  })
})

describe('a lost connection', () => {
  it('is opened again and the missed messages are loaded', async () => {
    const t = setup()
    t.server.mine = [ayse]
    t.server.messages = [customerSays(1)]
    t.agent.start()
    await t.goLive()
    t.sockets[0].onclose()
    assert.equal(t.state().connection, 'reconnecting')
    t.server.messages.push(customerSays(2), customerSays(3))
    await t.pass(1000)
    assert.equal(t.sockets.length, 2)
    t.emit({ type: 'message.new', message: customerSays(4) }) // a live one can arrive first
    t.server.messages.push(customerSays(4))
    await t.goLive()
    assert.deepEqual(bodies(t), ['Text 1', 'Text 2', 'Text 3', 'Text 4'])
    assert.equal(t.api.fetchMessages.mock.calls.at(-1).arguments[1], 1)
  })

  it('is noticed when the server stops answering pings', async () => {
    const t = setup()
    t.agent.start()
    await t.goLive()
    await t.pass(25_000)
    assert.deepEqual(t.sockets[0].sent, [{ type: 'ping' }])
    t.emit({ type: 'pong' })
    await t.pass(10_000)
    assert.equal(t.state().connection, 'live')
    await t.pass(15_000) // second ping, no answer
    await t.pass(10_000)
    assert.equal(t.state().connection, 'reconnecting')
    assert.equal(t.sockets[0].closed, true)
  })

  it('is retried less and less often, and right away when the browser is back online', async () => {
    const t = setup()
    t.server.fail.fetchQueue = [lost(), lost(), lost()]
    t.agent.start()
    t.sockets[0].onclose()
    await t.pass(1000)
    await t.pass(1000)
    assert.equal(t.api.fetchQueue.mock.callCount(), 1)
    await t.pass(1000)
    assert.equal(t.api.fetchQueue.mock.callCount(), 2)
    t.agent.wake()
    await settle()
    assert.equal(t.api.fetchQueue.mock.callCount(), 3)
    assert.equal(t.sockets.length, 1)
  })

  it('is not retried after the session ended', async () => {
    const t = setup()
    t.agent.start()
    await t.goLive()
    t.server.fail.fetchQueue = [refused(401, 'UNAUTHENTICATED')]
    t.sockets[0].onclose()
    await t.pass(1000)
    assert.equal(t.state().connection, 'ended')
    await t.pass(60_000)
    assert.equal(t.sockets.length, 1)
  })

  it('does not hide that a conversation was closed in the meantime', async () => {
    const t = setup()
    t.server.mine = [ayse]
    t.agent.start()
    await t.goLive()
    t.sockets[0].onclose()
    t.server.mine = []
    await t.pass(1000)
    await t.goLive()
    assert.equal(t.state().conversations[0].status, 'closed')
  })

  it('stays closed after the page is left', async () => {
    const t = setup()
    t.agent.start()
    await t.goLive()
    t.agent.stop()
    assert.equal(t.sockets[0].closed, true)
    t.sockets[0].onclose()
    await t.pass(60_000)
    assert.equal(t.sockets.length, 1)
  })
})

describe('claiming', () => {
  const waiting = { id: 1, customerName: 'Ayşe' }

  it('opens the conversation', async () => {
    const t = setup()
    t.server.queue = [waiting]
    t.agent.start()
    await t.goLive()
    await t.agent.claim(waiting)
    assert.equal(t.state().selectedId, 1)
    assert.deepEqual(t.state().claiming, [])
  })

  it('that another agent won explains it and refreshes the queue', async () => {
    const t = setup()
    t.server.queue = [waiting]
    t.agent.start()
    await t.goLive()
    t.server.queue = [{ id: 2, customerName: 'Mehmet' }]
    t.server.fail.claimConversation = [refused(409, 'ALREADY_CLAIMED')]
    await t.agent.claim(waiting)
    assert.match(t.state().notice, /Ayşe is no longer waiting/)
    assert.deepEqual(t.state().waiting, t.server.queue)
    assert.equal(t.state().selectedId, null)
  })

  it('still opens the conversation when only the answer was lost', async () => {
    const t = setup()
    t.agent.start()
    await t.goLive()
    t.server.fail.claimConversation = [lost()]
    t.server.mine = [ayse] // the server did apply it
    await t.agent.claim(waiting)
    assert.equal(t.state().selectedId, 1)
    assert.equal(t.state().notice, '')
  })

  it('never lets an older answer replace a newer queue event', async () => {
    const t = setup()
    t.agent.start()
    await t.goLive()
    const refreshing = t.agent.refresh()
    t.emit({ type: 'queue.updated', waiting: [waiting] })
    await refreshing
    assert.deepEqual(t.state().waiting, [waiting])
  })
})

describe('sending', () => {
  async function inConversation() {
    const t = setup()
    t.server.mine = [ayse]
    t.agent.start()
    await t.goLive()
    return t
  }

  it('shows a message once although the event and the answer both bring it', async () => {
    const t = await inConversation()
    t.agent.send(1, '  Evet, iade olur.  ')
    assert.equal(outboxOf(t.state(), 1)[0].status, 'sending')
    await settle()
    t.emit({ type: 'message.new', message: t.server.messages[0] })
    assert.deepEqual(bodies(t), ['Evet, iade olur.'])
    assert.deepEqual(outboxOf(t.state(), 1), [])
  })

  it('repeats an unconfirmed message with the same key after reconnecting, before newer ones', async () => {
    const t = await inConversation()
    t.server.fail.sendMessage = [Object.assign(lost(), { stored: true })]
    t.agent.send(1, 'First')
    t.agent.send(1, 'Second')
    await settle()
    assert.deepEqual(outboxOf(t.state(), 1).map((m) => m.status), ['unsent', 'unsent'])
    t.sockets[0].onclose()
    await t.pass(1000)
    await t.goLive()
    await settle()
    assert.deepEqual(t.server.posts.filter((key) => key === 'key-2').length, 1)
    assert.deepEqual(bodies(t), ['First', 'Second'])
    assert.equal(t.server.messages.length, 2)
    assert.deepEqual(outboxOf(t.state(), 1), [])
  })

  it('keeps the text when the customer has closed the conversation, and never sends it again', async () => {
    const t = await inConversation()
    t.server.fail.sendMessage = [refused(409, 'CONVERSATION_CLOSED')]
    t.agent.send(1, 'Too late')
    await settle()
    assert.deepEqual(outboxOf(t.state(), 1).map((m) => [m.body, m.status]), [['Too late', 'refused']])
    assert.equal(t.state().conversations[0].status, 'closed')
    t.agent.resend(1)
    await settle()
    assert.equal(t.server.posts.length, 1)
    t.agent.discard(1, 'key-1')
    assert.deepEqual(outboxOf(t.state(), 1), [])
  })

  it('ignores empty and too long texts', async () => {
    const t = await inConversation()
    t.agent.send(1, '   ')
    t.agent.send(1, 'x'.repeat(1001))
    await settle()
    assert.deepEqual(t.server.posts, [])
  })
})

describe('closing', () => {
  it('marks the conversation closed, or explains why it is still open', async () => {
    const t = setup()
    t.server.mine = [ayse]
    t.agent.start()
    await t.goLive()
    t.server.fail.closeConversation = [lost()]
    await t.agent.close(1)
    assert.match(t.state().notice, /could not be closed/)
    assert.equal(t.state().conversations[0].status, 'active')
    await t.agent.close(1)
    assert.equal(t.state().notice, '')
    assert.equal(t.state().conversations[0].status, 'closed')
  })
})
