# Sprint 5 live support chat API (SCRUM-80)

Backend for R13: a customer or guest opens a conversation from any page, it waits in a queue, exactly one support agent claims it, and both exchange text live. Built on the Sprint 4 plan ([sprint-4-support-chat-plan.md](sprint-4-support-chat-plan.md)) and spike. This is the contract for the customer chat widget (SCRUM-86) and the agent console (SCRUM-88).

Attachments and the customer context panel come with SCRUM-81 and are added to this page then.

## Demo accounts (development and test databases only)

| Role | Email | Password |
| --- | --- | --- |
| Support agent | `agent@dobby.test` | `DemoSupport2026` |
| Support agent 2 | `agent2@dobby.test` | `DemoSupport2026` |

Two agents, so a simultaneous claim can be shown. Run `npm run seed` (or `npm run db:reset -- --seed`) after pulling to create them.

## Who is who

Identity always comes from cookies, never from a request body or a socket message.

| Person | How the server knows | Can |
| --- | --- | --- |
| Customer | Login session cookie `dobby.sid` | Open one conversation at a time, write in it, read its history, close it |
| Guest | `dobby.support` cookie (HttpOnly, path `/support`, one day), set by `POST /support/conversations`. Only its SHA-256 hash is stored | Same as a customer, for the conversation tied to the cookie |
| Support agent | Login session with role `support_agent` | See the queue, claim, write in and close conversations they claimed |
| Other staff | Login session with another role | Nothing (403) |

If a person is logged in, the guest cookie is ignored. Someone else's conversation always looks like a missing one (`404 CONVERSATION_NOT_FOUND`).

## States

`waiting` → `active` → `closed`. Messages are refused while `waiting` (`NOT_ACTIVE`) and after `closed` (`CONVERSATION_CLOSED`). Closing frees the person to start a new conversation.

## HTTP endpoints

All responses have `Cache-Control: no-store`. Errors are `{ error: { code, message } }`. The frontend must call them with `credentials: "include"` (as for the cart), so the cookies are sent.

| Method and path | Who | Body | Response |
| --- | --- | --- | --- |
| `POST /support/conversations` | customer, guest (no cookie yet is fine) | `{ displayName? }` (guests; max 60 characters, default "Guest") | `201 { conversation }` new, `200 { conversation }` already open. Sets the guest cookie for a new guest |
| `GET /support/conversations/current` | anyone | – | `{ conversation, messages }`, or `{ conversation: null, messages: [] }` |
| `GET /support/conversations/:id/messages?after=<messageId>` | participants | – | `{ conversation, messages }` in sending order; `after` returns only newer messages (use it after a reconnect) |
| `POST /support/conversations/:id/messages` | participants | `{ body, clientMessageId }` | `201 { message, duplicate: false }`, or `200 { message, duplicate: true }` for a resend |
| `POST /support/conversations/:id/close` | participants | – | `{ conversation }` (closing twice is fine) |
| `GET /support/queue` | agents | – | `{ waiting: [{ id, customerName, customerType, openedAt }] }`, oldest first |
| `GET /support/agent/conversations` | agents | – | `{ conversations }`: the active ones this agent claimed |
| `POST /support/conversations/:id/claim` | agents | – | `{ conversation }`, or `409 ALREADY_CLAIMED` |

`conversation` = `{ id, status, customerType: "customer" | "guest", customerName, agentId, agentName, openedAt, claimedAt, closedAt }`

`message` = `{ id, conversationId, from: "customer" | "guest" | "agent", senderName, body, clientMessageId, sentAt, attachment: null }`

Rules for `body`: plain text, trimmed, 1–1000 characters. Show it as text (React does this by default); never insert it as HTML.

`clientMessageId`: 1–64 characters of letters, digits, `-` or `_`, made by the client for each new message (for example `crypto.randomUUID()`). Sending the same id again (after a dropped connection) stores nothing new and returns the first message with the same `id`. The frontend shows each message `id` once.

## WebSocket

`ws://localhost:3001/support/ws` (same host and port as the API).

```js
const socket = new WebSocket("ws://localhost:3001/support/ws");
socket.onmessage = (e) => handle(JSON.parse(e.data));
socket.send(JSON.stringify({ type: "message.send", conversationId, clientMessageId: crypto.randomUUID(), body }));
```

The browser sends the cookies and the `Origin` header itself. A connection is refused (HTTP 403) when the `Origin` is not in `FRONTEND_ORIGIN`, and (401) when there is no logged-in customer or agent and no valid guest cookie, so a guest calls `POST /support/conversations` first. Other staff roles get 403.

After logging out, the socket is closed with code `4401` at its next event.

**Client → server**

| type | Fields | Who |
| --- | --- | --- |
| `conversation.open` | `displayName?` | customer, guest that already has the cookie |
| `conversation.claim` | `conversationId` | agent |
| `message.send` | `conversationId`, `clientMessageId`, `body` | participants |
| `conversation.close` | `conversationId` | participants |
| `ping` | – | anyone (answered with `pong`) |

**Server → client**

| type | Fields | Sent to |
| --- | --- | --- |
| `ready` | customer/guest: `role`, `conversation` (or null), `messages`; agent: `role: "agent"`, `conversations` | the new connection, right after connecting (use it to rebuild the screen after a reload) |
| `queue.updated` | `waiting` (same shape as `GET /support/queue`) | all agents, when a conversation is opened, claimed, or closed while waiting |
| `conversation.opened` | `conversationId`, `status`, `conversation` | the sender of `conversation.open` |
| `conversation.claimed` | `conversationId`, `agentName`, `conversation` | the customer/guest and the claiming agent |
| `message.new` | `message` | both participants (a resend: only its sender, same `id`) |
| `conversation.closed` | `conversationId` | both participants |
| `error` | `code`, `message`, `requestType`, `conversationId` | the sender of the failed event |

Actions done over HTTP send the same live events, so the widget and the console can use either.

Error codes: `UNAUTHENTICATED`, `FORBIDDEN`, `CONVERSATION_NOT_FOUND`, `ALREADY_CLAIMED`, `NOT_ACTIVE`, `CONVERSATION_CLOSED`, `INVALID_MESSAGE`, `INVALID_CLIENT_MESSAGE_ID`, `UNKNOWN_EVENT`, `INVALID_JSON`, `RATE_LIMITED` (more than 20 events in 10 seconds on one connection), `INTERNAL_ERROR`.

## Reliability

- Every message is saved to MySQL before anyone is told about it; a reload loses nothing (`ready` or `GET .../messages`).
- Events from one connection are handled in the order they arrive, so quick messages are stored in typing order.
- Sending locks the conversation row: nothing can be written after a close, and two copies of one resend cannot both be stored.
- Dead connections are dropped by a ping every 30 seconds.
- The live hub is in the memory of one backend process, which is how the project runs. Several backend processes would need a shared message bus; not needed here.

## Tests

- `test/supportRules.test.js` (`npm test`): message, id and name rules, who is a participant, guest tokens, cookie parsing, origin check, rate limit.
- `db-tests/supportChat.spec.js` (`npm run test:db`): acceptance tests 1–8, 11 and 12 of the plan with real sign-in, MySQL and WebSockets, including simultaneous claims (repeated five times), simultaneous duplicate sends, ordering, reconnect, foreign origins and logout.
