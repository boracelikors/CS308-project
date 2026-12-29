// What the agent console knows, and how each change updates it (SCRUM-88).
// Plain functions: old state in, new state out. No network and no React here.

export const MAX_MESSAGE_LENGTH = 1000 // same limit as the server

export const initialState = {
  connection: 'connecting', // 'connecting' | 'live' | 'reconnecting' | 'ended'
  waiting: null, // the queue, oldest first; null until the server has sent it
  conversations: [], // conversations this agent claimed
  threads: {}, // conversation id -> { loaded, loading, failed, cursor, messages, unread }
  outbox: {}, // conversation id -> messages typed here that the server has not confirmed
  claiming: [], // ids with a claim request on its way
  selectedId: null,
  notice: '',
}

export const emptyThread = { loaded: false, loading: false, failed: false, cursor: 0, messages: [], unread: 0 }
export const threadOf = (state, id) => state.threads[id] ?? emptyThread
export const outboxOf = (state, id) => state.outbox[id] ?? []

export function setThread(state, id, change) {
  return { ...state, threads: { ...state.threads, [id]: { ...threadOf(state, id), ...change } } }
}

export function setOutbox(state, id, items) {
  return { ...state, outbox: { ...state.outbox, [id]: items } }
}

// Adds or updates a conversation. Closing is final, so an older answer that arrives
// late can never reopen a closed conversation.
export function putConversation(state, conversation) {
  const known = state.conversations.find((c) => c.id === conversation.id)
  if (known?.status === 'closed' && conversation.status !== 'closed') return state
  return {
    ...state,
    conversations: known
      ? state.conversations.map((c) => (c.id === conversation.id ? conversation : c))
      : [...state.conversations, conversation],
  }
}

export function markClosed(state, id) {
  return {
    ...state,
    conversations: state.conversations.map((c) => (c.id === id ? { ...c, status: 'closed' } : c)),
  }
}

// Adds messages to a conversation. The same message can arrive twice (live event, answer
// to a request, history after a reconnect), so each id is kept once, in sending order.
export function addMessages(state, id, incoming) {
  const thread = threadOf(state, id)
  const seen = new Set(thread.messages.map((m) => m.id))
  const added = incoming.filter((m) => !seen.has(m.id) && seen.add(m.id))
  if (added.length === 0) return state

  // The first load is history, not news
  const news = thread.loaded && state.selectedId !== id ? added.filter((m) => m.from !== 'agent').length : 0
  const sent = new Set(added.filter((m) => m.from === 'agent').map((m) => m.clientMessageId))
  const next = setThread(state, id, {
    messages: [...thread.messages, ...added].sort((a, b) => a.id - b.id),
    unread: thread.unread + news,
  })
  return setOutbox(next, id, outboxOf(next, id).filter((m) => !sent.has(m.clientMessageId)))
}

export function selectConversation(state, id) {
  const next = { ...state, selectedId: id, notice: '' }
  return state.threads[id] ? setThread(next, id, { unread: 0 }) : next
}

// Takes a closed conversation off the agent's list
export function removeConversation(state, id) {
  const { [id]: _thread, ...threads } = state.threads
  const { [id]: _outbox, ...outbox } = state.outbox
  return {
    ...state,
    threads,
    outbox,
    conversations: state.conversations.filter((c) => c.id !== id),
    selectedId: state.selectedId === id ? null : state.selectedId,
  }
}

// '' when the text can be sent. Counted in characters like the server does, so an emoji is one.
export function messageProblem(text) {
  const length = [...text.trim()].length
  if (length === 0) return 'Write a message first.'
  if (length > MAX_MESSAGE_LENGTH) return `Messages can have up to ${MAX_MESSAGE_LENGTH} characters. This one has ${length}.`
  return ''
}
