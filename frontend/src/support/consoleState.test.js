import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  initialState, addMessages, markClosed, messageProblem, outboxOf, putConversation,
  removeConversation, selectConversation, setOutbox, setThread, threadOf,
} from './consoleState.js'

const chat = (id, status = 'active') => ({ id, status, customerName: `Customer ${id}` })
const message = (id, from = 'customer', clientMessageId = `m${id}`) => ({ id, from, clientMessageId, body: `Text ${id}` })
const loaded = (id) => setThread(putConversation(initialState, chat(id)), id, { loaded: true })
const ids = (state, id) => threadOf(state, id).messages.map((m) => m.id)

describe('messages in the agent console', () => {
  it('are kept once and in sending order, whatever order they arrive in', () => {
    let state = addMessages(loaded(1), 1, [message(5), message(3)])
    state = addMessages(state, 1, [message(3), message(4), message(4)])
    assert.deepEqual(ids(state, 1), [3, 4, 5])
  })

  it('do not change the state when nothing is new', () => {
    const state = addMessages(loaded(1), 1, [message(5)])
    assert.equal(addMessages(state, 1, [message(5)]), state)
  })

  it('count as unread only when the customer wrote them in a conversation that is not open', () => {
    let state = addMessages(loaded(1), 1, [message(1), message(2, 'agent'), message(3, 'guest')])
    assert.equal(threadOf(state, 1).unread, 2)
    state = selectConversation(state, 1)
    assert.equal(threadOf(state, 1).unread, 0)
    state = addMessages(state, 1, [message(4)])
    assert.equal(threadOf(state, 1).unread, 0)
  })

  it('from the first load are history, not unread news', () => {
    const state = addMessages(putConversation(initialState, chat(1)), 1, [message(1), message(2)])
    assert.equal(threadOf(state, 1).unread, 0)
  })

  it('replace the waiting copy once the server confirms it, but a customer message never does', () => {
    const waiting = [{ clientMessageId: 'a', body: 'Hello', status: 'sending' }]
    let state = setOutbox(loaded(1), 1, waiting)
    state = addMessages(state, 1, [message(1, 'customer', 'a')])
    assert.deepEqual(outboxOf(state, 1), waiting)
    state = addMessages(state, 1, [message(2, 'agent', 'a')])
    assert.deepEqual(outboxOf(state, 1), [])
  })
})

describe('conversations in the agent console', () => {
  it('stay closed when an older answer arrives late', () => {
    const closed = markClosed(putConversation(initialState, chat(1)), 1)
    assert.equal(putConversation(closed, chat(1)).conversations[0].status, 'closed')
  })

  it('are updated in place', () => {
    const state = [chat(1), chat(2)].reduce(putConversation, initialState)
    const next = putConversation(state, { ...chat(1), customerName: 'New name' })
    assert.deepEqual(next.conversations.map((c) => c.customerName), ['New name', 'Customer 2'])
  })

  it('can be taken off the list without touching the others', () => {
    let state = selectConversation(addMessages(loaded(1), 1, [message(1)]), 1)
    state = removeConversation(putConversation(state, chat(2)), 1)
    assert.deepEqual(state.conversations.map((c) => c.id), [2])
    assert.equal(state.selectedId, null)
    assert.deepEqual(ids(state, 1), [])
  })
})

describe('message text', () => {
  it('must not be empty', () => {
    assert.match(messageProblem(' \n '), /Write a message/)
    assert.equal(messageProblem(' Evet, iade olur. '), '')
  })

  it('has up to 1000 characters, counted like the server does', () => {
    assert.equal(messageProblem('😀'.repeat(1000)), '')
    assert.match(messageProblem('ş'.repeat(1001)), /This one has 1001/)
  })
})
