// Support agent console (SCRUM-88). Contract: docs/sprint-5-support-chat-api.md
// The route is limited to support agents here; the server checks the role again on every request.
export default function AgentConsolePage() {
  return (
    <main className="manager-page support-page">
      <h1>Support</h1>
      <p>Customers who start a chat wait here until an agent claims the conversation.</p>
    </main>
  )
}
