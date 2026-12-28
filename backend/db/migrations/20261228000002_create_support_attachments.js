// SCRUM-81: files sent in live support chat (PDF, images, video).
// The file itself is stored on disk outside any public folder, under a random name
// (storage_key); this row keeps what the file is and which message it belongs to.
// content_type is the type found by reading the file's first bytes, not the type the
// browser claimed, and file_name is the cleaned name shown to the other person.

exports.up = async function (knex) {
  await knex.schema.createTable("support_attachments", (t) => {
    t.increments("id").primary();
    t.integer("message_id").unsigned().notNullable().unique("uq_support_attachment_message");
    t.integer("conversation_id").unsigned().notNullable();
    t.string("file_name", 120).notNullable();
    t.string("content_type", 50).notNullable();
    t.integer("size_bytes").unsigned().notNullable();
    t.specificType("storage_key", "CHAR(36)").notNullable().unique("uq_support_attachment_storage");
    t.dateTime("created_at", { precision: 3 }).notNullable().defaultTo(knex.raw("CURRENT_TIMESTAMP(3)"));

    t.foreign("message_id", "fk_support_attachment_message").references("support_messages.id").onDelete("CASCADE");
    t.foreign("conversation_id", "fk_support_attachment_conversation")
      .references("support_conversations.id")
      .onDelete("CASCADE");
  });

  await knex.raw(`
    ALTER TABLE support_attachments
      ADD CONSTRAINT chk_support_attachment_size CHECK (size_bytes > 0),
      ADD CONSTRAINT chk_support_attachment_type CHECK (content_type IN (
        'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp',
        'video/mp4', 'video/webm', 'video/quicktime'))
  `);
};

exports.down = async function (knex) {
  await knex.schema.dropTable("support_attachments");
};
