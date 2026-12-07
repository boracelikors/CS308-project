// SCRUM-70: keeps the support chat spike working (WebSocket on a free local port, no database)
const test = require("node:test");
const assert = require("node:assert/strict");
const { startSpikeServer, connectClient, parseBody } = require("../support/chatSpike");

const ofType = (type, extra = () => true) => (e) => e.type === type && extra(e);

async function setup(t) {
  const spike = await startSpikeServer();
  const opened = [];
  const connect = async (role, name) => {
    const client = await connectClient(spike.url);
    opened.push(client);
    client.send({ type: "hello", role, name });
    return client;
  };
  t.after(async () => {
    for (const c of opened) c.close();
    await spike.close();
  });
  return { spike, connect };
}

async function openConversation(connect) {
  const guest = await connect("guest", "Guest Deniz");
  const { conversationId } = await guest.next(ofType("conversation.opened"));
  return { guest, conversationId };
}

test("parseBody accepts trimmed text up to 1000 characters", () => {
  assert.equal(parseBody("  hello "), "hello");
  assert.equal(parseBody("ğ".repeat(1000)), "ğ".repeat(1000));
  for (const bad of ["", "   ", "x".repeat(1001), 42, null]) assert.equal(parseBody(bad), null);
});

test("a guest and an agent exchange text messages in order", async (t) => {
  const { connect } = await setup(t);
  const agent = await connect("agent", "Agent Ada");
  const { guest, conversationId } = await openConversation(connect);
  await agent.next(ofType("queue.updated", (e) => e.waiting.some((w) => w.id === conversationId)));

  agent.send({ type: "conversation.claim", conversationId });
  assert.equal((await guest.next(ofType("conversation.claimed"))).agentName, "Agent Ada");

  guest.send({ type: "message.send", conversationId, clientMessageId: "g1", body: "Hello" });
  await agent.next(ofType("message.new", (e) => e.message.clientMessageId === "g1"));
  agent.send({ type: "message.send", conversationId, clientMessageId: "a1", body: "Hi, how can I help?" });
  const reply = await guest.next(ofType("message.new", (e) => e.message.clientMessageId === "a1"));
  assert.equal(reply.message.body, "Hi, how can I help?");
  assert.equal(reply.message.from, "agent");
  assert.deepEqual(
    guest.events.filter((e) => e.type === "message.new").map((e) => e.message.id),
    [1, 2]
  );
});

test("messages wait until an agent claims the conversation", async (t) => {
  const { connect } = await setup(t);
  const { guest, conversationId } = await openConversation(connect);
  guest.send({ type: "message.send", conversationId, clientMessageId: "g1", body: "Anyone there?" });
  assert.equal((await guest.next(ofType("error"))).code, "NOT_ACTIVE");
});

test("only agents can claim, and two agents claiming at once give one winner", async (t) => {
  const { spike, connect } = await setup(t);
  const { guest, conversationId } = await openConversation(connect);
  guest.send({ type: "conversation.claim", conversationId });
  assert.equal((await guest.next(ofType("error"))).code, "FORBIDDEN");

  const ada = await connect("agent", "Agent Ada");
  const can = await connect("agent", "Agent Can");
  await ada.next(ofType("queue.updated"));
  await can.next(ofType("queue.updated"));
  ada.send({ type: "conversation.claim", conversationId });
  can.send({ type: "conversation.claim", conversationId });
  const claimed = await guest.next(ofType("conversation.claimed"));
  const loser = claimed.agentName === "Agent Ada" ? can : ada;
  assert.equal((await loser.next(ofType("error"))).code, "ALREADY_CLAIMED");
  assert.equal(spike.conversations.get(conversationId).agentName, claimed.agentName);
});

test("someone outside the conversation cannot write to it", async (t) => {
  const { connect } = await setup(t);
  const agent = await connect("agent", "Agent Ada");
  const { conversationId } = await openConversation(connect);
  agent.send({ type: "conversation.claim", conversationId });
  await agent.next(ofType("conversation.claimed"));
  const stranger = await connect("customer", "Other Customer");
  await stranger.next(ofType("conversation.opened"));
  stranger.send({ type: "message.send", conversationId, clientMessageId: "x1", body: "Let me in" });
  assert.equal((await stranger.next(ofType("error"))).code, "FORBIDDEN");
});

test("a resent message is stored once and invalid input is refused", async (t) => {
  const { spike, connect } = await setup(t);
  const agent = await connect("agent", "Agent Ada");
  const { guest, conversationId } = await openConversation(connect);
  agent.send({ type: "conversation.claim", conversationId });
  await guest.next(ofType("conversation.claimed"));
  for (let i = 0; i < 3; i++) {
    guest.send({ type: "message.send", conversationId, clientMessageId: "g1", body: "Only once" });
  }
  guest.send({ type: "message.send", conversationId, clientMessageId: "g2", body: "   " });
  assert.equal((await guest.next(ofType("error"))).code, "INVALID_MESSAGE");
  assert.equal(spike.conversations.get(conversationId).messages.length, 1);
});
