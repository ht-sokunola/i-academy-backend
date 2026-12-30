-- Each email of an admin's bulk message is an outbox row; this links the row back to the
-- message so its delivery counts can be kept. Nullable: ordinary emails have no bulk message.
ALTER TABLE "email_outbox" ADD COLUMN "message_id" UUID;

CREATE INDEX "email_outbox_message_id_idx" ON "email_outbox"("message_id");

ALTER TABLE "email_outbox"
  ADD CONSTRAINT "email_outbox_message_id_fkey"
  FOREIGN KEY ("message_id") REFERENCES "email_messages"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
