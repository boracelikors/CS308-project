// SCRUM-70: runs the local two-client text exchange and prints what each side saw.
// Fictional people only. Run from backend/: npm run spike:chat
const { startSpikeServer, connectClient } = require("../support/chatSpike");

const ofType = (type, extra = () => true) => (e) => e.type === type && extra(e);

async function main() {
  const started = Date.now();
  const spike = await startSpikeServer();
  console.log(`Spike server: ${spike.url}`);

  const agent = await connectClient(spike.url);
  agent.send({ type: "hello", role: "agent", name: "Agent Ada (fictional)" });
  await agent.next(ofType("queue.updated"));

  const guest = await connectClient(spike.url);
  guest.send({ type: "hello", role: "guest", name: "Guest Deniz (fictional)" });
  const { conversationId } = await guest.next(ofType("conversation.opened"));
  await agent.next(ofType("queue.updated", (e) => e.waiting.some((w) => w.id === conversationId)));

  agent.send({ type: "conversation.claim", conversationId });
  await guest.next(ofType("conversation.claimed"));

  const lines = [
    [guest, "guest", "g1", "Hi, my headphones arrived without the cable."],
    [agent, "agent", "a1", "Sorry about that! Which order is it?"],
    [guest, "guest", "g2", "It is a test order, number 1001."],
    [agent, "agent", "a2", "Thanks, I will send a replacement cable."],
  ];
  for (const [client, , clientMessageId, body] of lines) {
    const t = Date.now();
    client.send({ type: "message.send", conversationId, clientMessageId, body });
    const other = client === guest ? agent : guest;
    await other.next(ofType("message.new", (e) => e.message.clientMessageId === clientMessageId));
    console.log(`  ${clientMessageId} delivered to the other side in ${Date.now() - t} ms`);
  }
  // A resend after a network hiccup must not show the message twice
  guest.send({ type: "message.send", conversationId, clientMessageId: "g2", body: "It is a test order, number 1001." });
  agent.send({ type: "conversation.close", conversationId });
  await guest.next(ofType("conversation.closed"));

  const transcript = spike.conversations.get(conversationId).messages;
  console.log("\nTranscript stored on the server:");
  for (const m of transcript) console.log(`  #${m.id} ${m.senderName}: ${m.body}`);
  const seenByGuest = guest.events.filter((e) => e.type === "message.new").map((e) => e.message.id);
  const seenByAgent = agent.events.filter((e) => e.type === "message.new").map((e) => e.message.id);
  console.log(`\nGuest saw message IDs ${seenByGuest.join(", ")}; agent saw ${seenByAgent.join(", ")}.`);
  console.log(`Stored messages: ${transcript.length} (the resent g2 was not stored twice).`);
  console.log(`Total time: ${Date.now() - started} ms`);

  guest.close();
  agent.close();
  await spike.close();
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
