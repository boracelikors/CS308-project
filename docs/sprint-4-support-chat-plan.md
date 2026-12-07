# Sprint 4 live support chat plan (SCRUM-70)

Plan for R13 (live chat between customers and support agents), to be built in Sprint 5. This sprint specifies the conversation, queue and message events, and checks with a small local spike that two clients can exchange text over a WebSocket. Nothing here is wired into the shop yet. All names and messages used in the spike are fictional.

## Who takes part

| Person | How they are identified | What they can do |
| --- | --- | --- |
| Signed-in customer | The existing login session cookie (SCRUM-23) | Open a conversation, write in their own conversations, read their history |
| Guest | A random guest token the server sets in its own HttpOnly cookie when the guest opens a conversation; only its hash is stored | Open one conversation and write in it; reloading the page reconnects to the same conversation |
| Support agent | Login session with role `support_agent` | See the waiting queue, claim a conversation, write in conversations they claimed, close them, see the customer context |
| Other staff | Login session with another role | No access (403) |

A guest who signs in during a conversation keeps it: the conversation is linked to the account at that moment, the same way the guest cart is merged (SCRUM-32).

## Conversation states

`waiting` → `active` → `closed`

- **waiting**: opened by a customer or guest, in the queue, no agent yet. Messages are refused (`NOT_ACTIVE`) until an agent joins, so nobody types into the void. The page shows "An agent will be with you shortly."
- **active**: claimed by exactly one agent. Only the customer/guest and that agent can write.
- **closed**: by the agent or the customer. Read-only; a new question opens a new conversation.

## Queue and claim

- Agents see waiting conversations oldest first, with the customer's display name and when it was opened.
- Claiming is one conditional update, so two agents clicking at the same moment cannot both win:
  `UPDATE support_conversations SET status = 'active', agent_id = ? WHERE id = ? AND status = 'waiting'`
  One affected row means the agent won; zero means `409 ALREADY_CLAIMED`, and that agent's queue refreshes.
- Every connected agent gets `queue.updated` when a conversation is opened or claimed.

## Transport

- One WebSocket endpoint, `/support/ws`, on the same HTTP server as the API, using the `ws` package.
- The connection is accepted only if the `Origin` header is one of `FRONTEND_ORIGIN` (protects against other websites opening a socket with the user's cookie) and the session cookie or guest token is valid. Identity always comes from the cookie, never from a message.
- History and attachments go over normal HTTP endpoints; the socket only carries live events.
- Every message is saved to MySQL **before** it is sent to anyone, so a reload or a lost connection never loses a message.

## Message events

All events are JSON objects with a `type`.

**Client → server**

| type | Fields | Who |
| --- | --- | --- |
| `conversation.open` | `displayName` (guests only, optional) | Customer, guest |
| `conversation.claim` | `conversationId` | Agent |
| `message.send` | `conversationId`, `clientMessageId` (random, made by the client), `body` (text, 1–1000 characters after trimming) | Participants |
| `conversation.close` | `conversationId` | Participants |

**Server → client**

| type | Fields |
| --- | --- |
| `conversation.opened` | `conversationId`, `status` |
| `queue.updated` | `waiting: [{id, customerName, openedAt}]` (agents only) |
| `conversation.claimed` | `conversationId`, `agentName` |
| `message.new` | `message: {id, conversationId, from: "customer" | "guest" | "agent", senderName, body, sentAt, clientMessageId}` |
| `conversation.closed` | `conversationId` |
| `error` | `code`, `message`. Codes: `NOT_ACTIVE`, `ALREADY_CLAIMED`, `FORBIDDEN`, `INVALID_MESSAGE`, `CONVERSATION_NOT_FOUND`, `UNKNOWN_EVENT` |

`clientMessageId` makes sending safe to repeat: if the connection drops and the client sends the same message again, the server stores it once and answers with the same `message.id`. Clients show each `message.id` only once.

## Proposed tables (Sprint 5)

- `support_conversations(id, customer_id NULL, guest_token_hash NULL, guest_name NULL, agent_id NULL, status, opened_at, claimed_at, closed_at)`. Exactly one of `customer_id` / `guest_token_hash` is set; index on `(status, opened_at)` for the queue.
- `support_messages(id, conversation_id, sender_role, sender_id NULL, body, client_message_id, sent_at)`, unique on `(conversation_id, sender_role, client_message_id)` so a repeated send cannot create a second row.
- Later: `support_attachments(id, message_id, file_name, content_type, size_bytes, storage_key)`.

## Spike result

The spike is `backend/support/chatSpike.js`: an in-memory version of the events above, without a database or real sign-in (the client says who it is in a `hello` event). Run it from `backend/`:

```
npm run spike:chat
```

Recorded on 7 December 2026 (Node.js 26, macOS):

```
Spike server: ws://127.0.0.1:54602/support/ws
  g1 delivered to the other side in 1 ms
  a1 delivered to the other side in 0 ms
  g2 delivered to the other side in 0 ms
  a2 delivered to the other side in 0 ms

Transcript stored on the server:
  #1 Guest Deniz (fictional): Hi, my headphones arrived without the cable.
  #2 Agent Ada (fictional): Sorry about that! Which order is it?
  #3 Guest Deniz (fictional): It is a test order, number 1001.
  #4 Agent Ada (fictional): Thanks, I will send a replacement cable.

Guest saw message IDs 1, 2, 3, 4, 3; agent saw 1, 2, 3, 4, 3.
Stored messages: 4 (the resent g2 was not stored twice).
Total time: 11 ms
```

What it showed:

- A guest and an agent connect, the agent sees the waiting conversation, claims it, and both sides receive every message in the same order.
- A message sent again with the same `clientMessageId` is stored once. It is delivered again with the **same** ID (3 above), so the client must skip IDs it already shows; this is now part of the contract.
- `test/supportChatSpike.test.js` (part of `npm test`) also checks: no messages before a claim, only agents can claim, two simultaneous claims give exactly one winner, an outsider cannot write into a conversation, and blank or too long messages are refused.

## Next steps for Sprint 5

1. **Role checks.** Authenticate the socket upgrade with the existing session middleware and reject a wrong `Origin`. Customers only see their own conversations, guests only the one tied to their token, only `support_agent` can claim, and only the claiming agent can write. Return the same `CONVERSATION_NOT_FOUND` for someone else's conversation as for a missing one.
2. **Customer context for the agent.** A read-only panel, visible only to the agent who claimed the conversation: name and email, current cart (`cart/cartStore.js`), orders with status (`orders/orderStore.js`) and wishlist (`wishlist/wishlistStore.js`). Never card data or password hashes. Guests have no context unless they sign in.
3. **Attachments (PDF, images, video).** Upload over HTTP, not the socket. Accept only those types, checked by file content, not just the name; limit the size (for example 10 MB, larger for video). Store files outside the public folder under a random name and serve them only to the two participants. The socket then announces a message with an attachment.
4. **Simultaneous claims.** Use the conditional `UPDATE` above and test it with two agents against MySQL, as the cart and checkout tests already do.
5. **Reliability.** Save before broadcasting, reload history over HTTP after a reconnect, limit messages per minute per sender, and close idle sockets.

## Acceptance tests for Sprint 5

Each one runs in `db-tests/` against `dobby_test` with fictional accounts, using the real app and real sign-in:

1. A signed-in customer opens a conversation; it appears in every connected agent's queue as `waiting`.
2. A guest opens a conversation, reloads the page, and is reconnected to the same conversation through the guest cookie.
3. A message sent before an agent joins is refused with `NOT_ACTIVE`.
4. Two agents claim the same conversation at the same moment: exactly one gets it, the other gets `ALREADY_CLAIMED`, and the row has one `agent_id`.
5. Customer and agent exchange messages; both receive them in the same order and the history endpoint returns the same list after a reconnect.
6. Sending the same `clientMessageId` three times stores one message.
7. A second customer, another agent, a product manager and a guest without the token cannot read or write the conversation (403 or not found).
8. A socket opened from a foreign `Origin` or without a valid session is refused.
9. The claiming agent sees the customer's cart, orders and wishlist; no other agent and no customer can call that context endpoint.
10. A PDF, a PNG and a short MP4 can be attached and downloaded by both participants; an executable renamed to `.pdf` and an oversized file are refused; a third person cannot download them.
11. After `conversation.close`, sending is refused and the conversation leaves the queue.
12. Messages are trimmed text of 1–1000 characters and are shown as plain text (no HTML).
