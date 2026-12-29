// Support agent console (SCRUM-88). Contract: docs/sprint-5-support-chat-api.md
// The route is limited to support agents here; the server checks the role again on every request.
import { useState } from 'react'
import ConversationPanel from './ConversationPanel.jsx'
import { MyConversations, WaitingList } from './ConversationLists.jsx'
import CustomerPanel from './CustomerPanel.jsx'
import { useAgentConsole } from './useAgentConsole.js'

const CONNECTION_TEXT = {
  connecting: 'Connecting…',
  live: 'Connected. New chats and messages appear by themselves.',
  reconnecting: 'Connection lost. Connecting again…',
  ended: 'Your access to support has ended. Please sign in again.',
}

export default function AgentConsolePage() {
  const [state, agent] = useAgentConsole()
  const [drafts, setDrafts] = useState({}) // conversation id -> text not sent yet
  const selected = state.conversations.find((c) => c.id === state.selectedId)

  return (
    <main className="manager-page support-page">
      <h1>Support</h1>
      <p role="status" className={`support-connection support-connection--${state.connection}`}>{CONNECTION_TEXT[state.connection]}</p>
      {state.notice && <p role="alert" className="support-notice">{state.notice}</p>}
      <div className="support-console">
        <div className="support-lists">
          <WaitingList waiting={state.waiting} claiming={state.claiming} onClaim={agent.claim} onRefresh={agent.refresh} />
          <MyConversations state={state} onSelect={agent.select} />
        </div>
        {selected ? (
          <ConversationPanel key={selected.id} conversation={selected} state={state} agent={agent}
            draft={drafts[selected.id] ?? ''} onDraft={(text) => setDrafts((all) => ({ ...all, [selected.id]: text }))} />
        ) : (
          <p className="support-empty">Claim a waiting conversation, or pick one of yours, to see its messages.</p>
        )}
        {selected && <CustomerPanel key={`customer-${selected.id}`} conversation={selected} />}
      </div>
    </main>
  )
}
