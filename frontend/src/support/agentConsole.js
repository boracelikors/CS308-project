// The live part of the agent console (SCRUM-88), without React so it can be tested alone.
//
// Two channels to the server:
//   WebSocket  the server tells us what changed: the queue, new messages, closed conversations
//   HTTP       everything the agent does (claim, send, close) and loading history. Each request
//              has its own answer, so we always know which message failed.
//
// When the connection drops, the console connects again, asks for the messages it missed and
// sends unconfirmed messages again. A repeated message keeps its clientMessageId, so the
// server stores it once.
import {
  initialState, threadOf, outboxOf, setThread, setOutbox, putConversation, markClosed,
  addMessages, selectConversation, removeConversation, messageProblem,
} from './consoleState.js'
import { HISTORY_PAGE } from './supportApi.js'

const RETRY_DELAYS = [1000, 2000, 5000, 10_000] // then every 10 seconds
const PING_EVERY = 25_000
const ANSWER_WITHIN = 10_000

const noAccess = (error) => error?.status === 401 || error?.status === 403

export function createAgentConsole({ api, openSocket, newId = () => globalThis.crypto.randomUUID() }) {
  let state = initialState
  const listeners = new Set()
  const sending = new Set() // conversations whose outbox is being sent right now

  // One run lasts from start() to stop(). Answers that arrive for an older run are ignored.
  let run = null
  let queueEvents = 0

  function update(change) {
    const next = change(state)
    if (next === state) return
    state = next
    for (const listener of listeners) listener()
  }
  const patch = (values) => update((s) => ({ ...s, ...values }))

  // ---- Connection ----

  function connect() {
    const current = run
    const socket = openSocket()
    current.socket = socket
    const isCurrent = () => run === current && current.socket === socket
    socket.onmessage = ({ data }) => { if (isCurrent()) receive(JSON.parse(data)) }
    socket.onclose = () => { if (isCurrent()) connectionLost() }
    expectAnswer()
  }

  // A connection can die without the browser noticing (sleep, lost Wi-Fi). So we ping, and
  // no answer in time counts as a lost connection.
  function expectAnswer() {
    clearTimeout(run.deadline)
    run.deadline = setTimeout(connectionLost, ANSWER_WITHIN)
  }

  function ping() {
    run.socket.send(JSON.stringify({ type: 'ping' }))
    expectAnswer()
  }

  function releaseSocket() {
    clearTimeout(run.deadline)
    clearInterval(run.pinger)
    const { socket } = run
    run.socket = null
    socket?.close()
  }

  function connectionLost() {
    releaseSocket()
    patch({ connection: 'reconnecting' })
    const delay = RETRY_DELAYS[Math.min(run.attempt, RETRY_DELAYS.length - 1)]
    run.attempt += 1
    run.retry = setTimeout(reconnect, delay)
  }

  // A refused socket does not say why. A normal request does: 401 means signed out (the
  // session provider then shows the sign-in page), so there is no point in trying again.
  async function reconnect() {
    const current = run
    current.retry = null
    try {
      const waiting = await api.fetchQueue()
      if (run !== current) return
      patch({ waiting })
    } catch (error) {
      if (run !== current) return
      if (noAccess(error)) patch({ connection: 'ended' })
      else connectionLost()
      return
    }
    connect()
  }

  // ---- Events from the server ----

  function receive(event) {
    // While connecting, only "ready" (or an error) is the answer we wait for
    if (state.connection === 'live' || event.type === 'ready') clearTimeout(run.deadline)
    switch (event.type) {
      case 'ready':
        return ready(event.conversations)
      case 'queue.updated':
        queueEvents += 1
        return patch({ waiting: event.waiting })
      case 'conversation.claimed': // also when this agent claimed it in another tab
        update((s) => putConversation(s, event.conversation))
        return loadOnce(event.conversationId)
      case 'message.new':
        return update((s) => addMessages(s, event.message.conversationId, [event.message]))
      case 'conversation.closed':
        return update((s) => markClosed(s, event.conversationId))
      case 'error':
        // Before "ready" the server could not prepare the console: connect again
        if (state.connection !== 'live') return connectionLost()
        return refreshLists().catch(() => {})
      default:
        return undefined
    }
  }

  // First event of every connection, also after a reconnect
  function ready(conversations) {
    run.attempt = 0
    clearInterval(run.pinger)
    run.pinger = setInterval(ping, PING_EVERY)
    update((s) => conversations.reduce(putConversation, { ...s, connection: 'live' }))
    // A conversation missing from the list may have been closed while we were away. Its
    // history says so, and brings the last messages too.
    for (const c of state.conversations) {
      if (c.status !== 'closed' || !threadOf(state, c.id).loaded) loadMessages(c.id)
      resend(c.id)
    }
  }

  async function refreshLists() {
    const current = run
    const before = queueEvents
    const [waiting, conversations] = await Promise.all([api.fetchQueue(), api.fetchMyConversations()])
    if (run !== current) return conversations
    // A queue event that arrived in the meantime is newer than this answer
    if (before === queueEvents) patch({ waiting })
    update((s) => conversations.reduce(putConversation, s))
    return conversations
  }

  // ---- Messages ----

  // Loads everything after the last loaded page. Live messages do not move the cursor, so
  // a gap from a dropped connection is always filled.
  async function loadMessages(id) {
    const current = run
    update((s) => setThread(s, id, { loading: true, failed: false }))
    try {
      for (;;) {
        const { conversation, messages } = await api.fetchMessages(id, threadOf(state, id).cursor)
        if (run !== current || !state.conversations.some((c) => c.id === id)) return
        update((s) => {
          const next = addMessages(putConversation(s, conversation), id, messages)
          return messages.length ? setThread(next, id, { cursor: messages.at(-1).id }) : next
        })
        if (messages.length < HISTORY_PAGE) break
      }
      update((s) => setThread(s, id, { loaded: true, loading: false }))
    } catch {
      if (run === current) update((s) => setThread(s, id, { loading: false, failed: true }))
    }
  }

  function loadOnce(id) {
    const { loaded, loading } = threadOf(state, id)
    if (!loaded && !loading) loadMessages(id)
  }

  const setStatus = (id, matches, values) =>
    update((s) => setOutbox(s, id, outboxOf(s, id).map((m) => (matches(m) ? { ...m, ...values } : m))))

  // Sends the outbox of one conversation one by one, so messages keep their typing order
  async function flush(id) {
    if (sending.has(id)) return
    sending.add(id)
    try {
      for (;;) {
        const next = outboxOf(state, id).find((m) => m.status === 'sending')
        if (!next) return
        const isNext = (m) => m.clientMessageId === next.clientMessageId
        try {
          const message = await api.sendMessage(id, next)
          update((s) => {
            const added = addMessages(s, id, [message])
            return setOutbox(added, id, outboxOf(added, id).filter((m) => !isNext(m)))
          })
        } catch (error) {
          if (error.uncertain) {
            // It may or may not have arrived. Later messages wait, or the order would change.
            setStatus(id, (m) => m.status === 'sending', { status: 'unsent' })
          } else {
            setStatus(id, isNext, { status: 'refused', error: error.message })
            if (error.code === 'CONVERSATION_CLOSED') update((s) => markClosed(s, id))
          }
        }
      }
    } finally {
      sending.delete(id)
    }
  }

  function resend(id) {
    if (!outboxOf(state, id).some((m) => m.status === 'unsent')) return
    setStatus(id, (m) => m.status === 'unsent', { status: 'sending' })
    flush(id)
  }

  // ---- What the agent can do ----

  function send(id, text) {
    if (messageProblem(text)) return
    const message = { clientMessageId: newId(), body: text.trim(), status: 'sending' }
    update((s) => setOutbox(s, id, [...outboxOf(s, id), message]))
    // Anything still unsent was typed earlier, so it goes first
    setStatus(id, (m) => m.status === 'unsent', { status: 'sending' })
    flush(id)
  }

  function open(conversation) {
    update((s) => selectConversation(putConversation(s, conversation), conversation.id))
    loadOnce(conversation.id)
  }

  async function claim({ id, customerName }) {
    if (state.claiming.includes(id)) return
    const current = run
    update((s) => ({ ...s, notice: '', claiming: [...s.claiming, id] }))
    try {
      const conversation = await api.claimConversation(id)
      if (run === current) open(conversation)
    } catch (error) {
      if (run !== current || error.status === 401) return
      // Look again: the queue is out of date, or our claim worked and only its answer was lost
      const mine = await refreshLists().catch(() => [])
      if (run !== current) return
      const claimed = mine.find((c) => c.id === id)
      if (claimed) open(claimed)
      else if (error.status === 409 || error.status === 404) {
        patch({ notice: `${customerName} is no longer waiting. Another agent took the conversation, or it was closed.` })
      } else patch({ notice: `The conversation with ${customerName} could not be claimed. ${error.message}` })
    } finally {
      update((s) => ({ ...s, claiming: s.claiming.filter((x) => x !== id) }))
    }
  }

  async function close(id) {
    patch({ notice: '' })
    try {
      const conversation = await api.closeConversation(id)
      update((s) => putConversation(s, conversation))
    } catch (error) {
      patch({ notice: `The conversation could not be closed. ${error.message}` })
    }
  }

  async function refresh() {
    patch({ notice: '' })
    try {
      await refreshLists()
    } catch (error) {
      patch({ notice: `The queue could not be refreshed. ${error.message}` })
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    start() {
      run = { socket: null, attempt: 0, retry: null, deadline: null, pinger: null }
      patch({ connection: 'connecting' })
      connect()
    },
    stop() {
      clearTimeout(run.retry)
      releaseSocket()
      run = null
    },
    // The browser is back online: do not wait for the next try
    wake() {
      if (run?.retry) {
        clearTimeout(run.retry)
        reconnect()
      } else if (run?.socket && state.connection === 'live') ping()
    },
    refresh,
    claim,
    send,
    resend,
    close,
    select(id) {
      update((s) => selectConversation(s, id))
      loadOnce(id)
    },
    loadMessages,
    discard: (id, clientMessageId) =>
      update((s) => setOutbox(s, id, outboxOf(s, id).filter((m) => m.clientMessageId !== clientMessageId))),
    remove: (id) => update((s) => removeConversation(s, id)),
  }
}
