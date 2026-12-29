import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { API_BASE_URL } from '../api/request.js'
import { messageProblem, outboxOf, threadOf } from './consoleState.js'
import { formatDateTime, formatSize } from './supportFormat.js'

// The server checks on every download that this agent takes part in the conversation.
// A new tab, so a failed download never replaces the console.
function AttachmentLink({ attachment }) {
  return (
    <a className="support-file" href={`${API_BASE_URL}${attachment.url}`} target="_blank" rel="noreferrer">
      Download {attachment.fileName} ({formatSize(attachment.sizeBytes)})
    </a>
  )
}

function Message({ message }) {
  const own = message.from === 'agent'
  return (
    <li className={own ? 'support-message support-message--own' : 'support-message'}>
      <p className="support-meta">{own ? 'You' : message.senderName} · {formatDateTime(message.sentAt)}</p>
      {message.body && <p className="support-text">{message.body}</p>}
      {message.attachment && <AttachmentLink attachment={message.attachment} />}
    </li>
  )
}

// Typed here, not confirmed by the server yet
function PendingMessage({ message, onResend, onDiscard }) {
  return (
    <li className="support-message support-message--own support-message--pending">
      <p className="support-meta">{message.status === 'sending' ? 'Sending…' : 'Not sent'}</p>
      <p className="support-text">{message.body}</p>
      {message.status === 'unsent' && (
        <>
          <p role="alert">The server did not confirm this message.</p>
          <button type="button" onClick={onResend}>Send again</button>
        </>
      )}
      {message.status === 'refused' && (
        <>
          <p role="alert">{message.error}</p>
          <button type="button" className="button-quiet" onClick={onDiscard}>Remove</button>
        </>
      )}
    </li>
  )
}

function MessageList({ thread, outbox, customerName, onResend, onDiscard }) {
  const list = useRef(null)
  const atEnd = useRef(true)

  // Follow new messages, unless the agent scrolled up to read older ones
  useLayoutEffect(() => {
    if (atEnd.current) list.current.scrollTop = list.current.scrollHeight
  }, [thread.messages, outbox])

  function onScroll() {
    const { scrollTop, scrollHeight, clientHeight } = list.current
    atEnd.current = scrollHeight - scrollTop - clientHeight < 40
  }

  return (
    <ol className="support-messages" ref={list} onScroll={onScroll} role="log" aria-label={`Messages with ${customerName}`} tabIndex={0}>
      {thread.messages.map((m) => <Message key={`${m.from}:${m.clientMessageId}`} message={m} />)}
      {outbox.map((m) => (
        <PendingMessage key={`agent:${m.clientMessageId}`} message={m} onResend={onResend} onDiscard={() => onDiscard(m.clientMessageId)} />
      ))}
    </ol>
  )
}

function Composer({ customerName, draft, onDraft, onSend }) {
  const [error, setError] = useState('')
  const input = useRef(null)

  // Shown right after the agent claims or picks a conversation: ready to type
  useEffect(() => input.current.focus(), [])

  function submit(event) {
    event.preventDefault()
    const problem = messageProblem(draft)
    setError(problem)
    input.current.focus()
    if (problem) return
    onSend(draft)
    onDraft('')
  }

  function onKeyDown(event) {
    // Enter also confirms a suggestion of an input method; that must not send the message
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) submit(event)
  }

  return (
    <form className="support-composer" onSubmit={submit} noValidate>
      <label htmlFor="support-message">Message to {customerName}</label>
      <textarea id="support-message" ref={input} rows={3} value={draft} aria-invalid={Boolean(error)}
        aria-describedby={error ? 'support-message-hint support-message-error' : 'support-message-hint'}
        onChange={(event) => { setError(''); onDraft(event.target.value) }} onKeyDown={onKeyDown} />
      {error && <p id="support-message-error" role="alert" className="field-error">{error}</p>}
      <div className="support-send">
        <button type="submit">Send</button>
        <p id="support-message-hint" className="support-meta">Enter sends, Shift + Enter starts a new line.</p>
      </div>
    </form>
  )
}

// Closing cannot be undone, so it asks first
function CloseControl({ customerName, onClose }) {
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const keep = useRef(null)

  useEffect(() => { if (asking) keep.current?.focus() }, [asking])

  async function confirm() {
    setBusy(true)
    await onClose()
    setBusy(false)
    setAsking(false)
  }

  if (!asking) return <button type="button" className="button-quiet" onClick={() => setAsking(true)}>Close conversation</button>
  return (
    <div className="support-close" role="group" aria-label={`Confirm closing the conversation with ${customerName}`}>
      <p><strong>Close this conversation?</strong> Nobody can write in it afterwards. {customerName} can start a new one.</p>
      <div className="manager-actions">
        <button type="button" disabled={busy} onClick={confirm}>{busy ? 'Closing…' : 'Yes, close'}</button>
        <button ref={keep} type="button" className="button-quiet" disabled={busy} onClick={() => setAsking(false)}>Keep it open</button>
      </div>
    </div>
  )
}

// Render with key={conversation.id}, so nothing carries over to another conversation
export default function ConversationPanel({ conversation, state, agent, draft, onDraft }) {
  const { id, customerName } = conversation
  const thread = threadOf(state, id)
  const closed = conversation.status === 'closed'

  return (
    <section className="support-conversation" aria-labelledby="conversation-title">
      <h2 id="conversation-title">{customerName}</h2>
      {thread.loading && !thread.loaded && <p role="status">Loading messages…</p>}
      {thread.failed && (
        <p role="alert">
          {thread.loaded ? 'Some new messages may be missing.' : 'The messages could not be loaded.'}{' '}
          <button type="button" onClick={() => agent.loadMessages(id)}>Load again</button>
        </p>
      )}
      <MessageList thread={thread} outbox={outboxOf(state, id)} customerName={customerName}
        onResend={() => agent.resend(id)} onDiscard={(clientMessageId) => agent.discard(id, clientMessageId)} />
      {closed ? (
        <>
          <p role="status">This conversation is closed.</p>
          <button type="button" className="button-quiet" onClick={() => agent.remove(id)}>Remove from my list</button>
        </>
      ) : (
        <>
          <Composer customerName={customerName} draft={draft} onDraft={onDraft} onSend={(text) => agent.send(id, text)} />
          <CloseControl customerName={customerName} onClose={() => agent.close(id)} />
        </>
      )}
    </section>
  )
}
