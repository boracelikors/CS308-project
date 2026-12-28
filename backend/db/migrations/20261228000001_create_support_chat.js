// SCRUM-80: live support conversations and their messages (plan: docs/sprint-4-support-chat-plan.md).
//
// support_conversations: one row per chat. Exactly one of customer_id / guest_token_hash
// is set. A guest is recognised by a random token in an HttpOnly cookie; only its
// SHA-256 hash is stored here, so a database leak does not give anyone the token.
//
// open_owner_key is "c:<customer id>" or "g:<guest token hash>" while the conversation is
// waiting or active, and NULL once it is closed. Its unique index means one person can
// have at most one open conversation, even if they press "start chat" twice at once
// (MySQL allows many NULLs in a unique index, so closed conversations never collide).
//
// support_messages: saved before anyone is told about them. The unique key on
// (conversation_id, sender_role, client_message_id) makes a resent message a no-op.

exports.up = async function (knex) {
  await knex.schema.createTable("support_conversations", (t) => {
    t.increments("id").primary();
    t.integer("customer_id").unsigned().nullable();
    t.specificType("guest_token_hash", "CHAR(64)").nullable();
    t.string("guest_name", 60).nullable();
    t.integer("agent_id").unsigned().nullable();
    t.enu("status", ["waiting", "active", "closed"]).notNullable().defaultTo("waiting");
    t.string("open_owner_key", 80).nullable().unique("uq_support_open_owner");
    t.dateTime("opened_at", { precision: 3 }).notNullable().defaultTo(knex.raw("CURRENT_TIMESTAMP(3)"));
    t.dateTime("claimed_at", { precision: 3 }).nullable();
    t.dateTime("closed_at", { precision: 3 }).nullable();

    // Accounts are not deleted while they have support history
    t.foreign("customer_id", "fk_support_conv_customer").references("users.id").onDelete("RESTRICT");
    t.foreign("agent_id", "fk_support_conv_agent").references("users.id").onDelete("RESTRICT");
    // The agent queue: waiting conversations, oldest first
    t.index(["status", "opened_at"], "idx_support_conv_queue");
    t.index(["agent_id", "status"], "idx_support_conv_agent");
    t.index(["customer_id"], "idx_support_conv_customer");
  });

  await knex.raw(`
    ALTER TABLE support_conversations
      ADD CONSTRAINT chk_support_conv_one_owner
        CHECK ((customer_id IS NULL) <> (guest_token_hash IS NULL)),
      ADD CONSTRAINT chk_support_conv_active_has_agent
        CHECK (status <> 'active' OR agent_id IS NOT NULL),
      ADD CONSTRAINT chk_support_conv_open_key
        CHECK ((status = 'closed') = (open_owner_key IS NULL))
  `);

  await knex.schema.createTable("support_messages", (t) => {
    t.increments("id").primary();
    t.integer("conversation_id").unsigned().notNullable();
    t.enu("sender_role", ["customer", "guest", "agent"]).notNullable();
    t.integer("sender_id").unsigned().nullable(); // users.id; NULL for guests
    // Plain text, trimmed, 1-1000 characters. NULL only for a message that carries a file (SCRUM-81)
    t.string("body", 1000).nullable();
    t.string("client_message_id", 64).notNullable();
    t.dateTime("sent_at", { precision: 3 }).notNullable().defaultTo(knex.raw("CURRENT_TIMESTAMP(3)"));

    t.foreign("conversation_id", "fk_support_msg_conversation")
      .references("support_conversations.id")
      .onDelete("CASCADE");
    t.unique(["conversation_id", "sender_role", "client_message_id"], { indexName: "uq_support_msg_client_id" });
  });
};

exports.down = async function (knex) {
  await knex.schema.dropTable("support_messages");
  await knex.schema.dropTable("support_conversations");
};
