// Support agent console (SCRUM-88). Contract: docs/sprint-5-support-chat-api.md
// The route is limited to support agents here; the server checks the role again on every request.
import { MyConversations, WaitingList } from './ConversationLists.jsx'
import { useAgentConsole } from './useAgentConsole.js'

const CONNECTION_TEXT = {
  connecting: 'Connecting…',
  live: 'Connected. New chats and messages appear by themselves.',
  reconnecting: 'Connection lost. Connecting again…',
  ended: 'Your access to support has ended. Please sign in again.',
}

export default function AgentConsolePage() {
  const [state, agent] = useAgentConsole()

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
      </div>
    </main>
  )
}
