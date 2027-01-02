-- Staff notifications and the portal inbox are gone.
DROP TABLE "notification_recipients";
DROP TABLE "notifications";
ALTER TABLE "notification_preferences" DROP COLUMN "inbox_copy_emails";

-- Bulk email is gone. `email_templates` and `email_messages` stay for the old API.
ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_message_id_fkey";
DROP INDEX "email_outbox_message_id_idx";
ALTER TABLE "email_outbox" DROP COLUMN "message_id";

-- Microsoft Teams is no longer a meeting provider. Its past meetings keep their join link.
UPDATE "meeting_provider_settings" SET "provider" = 'none' WHERE "provider" = 'teams';
UPDATE "meetings" SET "provider" = 'none' WHERE "provider" = 'teams';
ALTER TABLE "meeting_provider_settings" DROP COLUMN "teams";
