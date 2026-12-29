import { formatDateTime } from './supportFormat.js'
import { threadOf } from './consoleState.js'

const typeLabel = (conversation) => (conversation.customerType === 'guest' ? 'Guest' : 'Customer')

// Conversations nobody has claimed yet, oldest first
export function WaitingList({ waiting, claiming, onClaim, onRefresh }) {
  return (
    <section aria-labelledby="waiting-title">
      <h2 id="waiting-title">Waiting{waiting ? ` (${waiting.length})` : ''}</h2>
      {waiting === null && <p>Loading the queue…</p>}
      {waiting?.length === 0 && <p>Nobody is waiting.</p>}
      {waiting?.length > 0 && (
        <ul className="support-list">
          {waiting.map((c) => (
            <li key={c.id}>
              <p className="support-name">{c.customerName}</p>
              <p className="support-meta">{typeLabel(c)} · since {formatDateTime(c.openedAt)}</p>
              <button type="button" disabled={claiming.includes(c.id)} aria-label={`Claim conversation with ${c.customerName}`} onClick={() => onClaim(c)}>
                {claiming.includes(c.id) ? 'Claiming…' : 'Claim'}
              </button>
            </li>
          ))}
        </ul>
      )}
      <button type="button" className="button-quiet" onClick={onRefresh}>Refresh queue</button>
    </section>
  )
}

// Conversations this agent claimed. A closed one stays until the agent removes it.
export function MyConversations({ state, onSelect }) {
  return (
    <section aria-labelledby="mine-title">
      <h2 id="mine-title">My conversations</h2>
      {state.conversations.length === 0 ? <p>Claim a conversation to start.</p> : (
        <ul className="support-list">
          {state.conversations.map((c) => {
            const { unread } = threadOf(state, c.id)
            return (
              <li key={c.id}>
                <button type="button" className="support-pick" aria-current={state.selectedId === c.id ? 'true' : undefined} onClick={() => onSelect(c.id)}>
                  <span className="support-name">{c.customerName}</span>
                  <span className="support-meta">{typeLabel(c)}{c.status === 'closed' ? ' · closed' : ''}</span>
                  {unread > 0 && <span className="support-unread">{unread} new</span>}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}
