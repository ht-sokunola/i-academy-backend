-- The four switches kept names from a time of SMS and browser push; each now governs a kind of
-- email (decision 30). They are renamed in place to say what they do. Every stored value is
-- kept: nothing is dropped and nothing is re-added.
--
--   email_notifications -> email_enabled       the master switch for all optional email
--   push_notifications  -> reminder_emails     session starting soon, assessment closing soon
--   weekly_reports      -> result_emails       the score once an assessment is marked
--   sms_notifications   -> inbox_copy_emails   an email copy of portal notifications
ALTER TABLE "notification_preferences" RENAME COLUMN "email_notifications" TO "email_enabled";
ALTER TABLE "notification_preferences" RENAME COLUMN "push_notifications" TO "reminder_emails";
ALTER TABLE "notification_preferences" RENAME COLUMN "weekly_reports" TO "result_emails";
ALTER TABLE "notification_preferences" RENAME COLUMN "sms_notifications" TO "inbox_copy_emails";

-- `email_notifications` did two jobs: the master switch, and the switch for updates about
-- sessions and assessments. The second job gets its own column. It starts on for everyone,
-- which changes nobody's mail: where the old switch was on, updates are still sent; where it
-- was off, the master switch (the same stored value) still stops them along with the rest.
ALTER TABLE "notification_preferences" ADD COLUMN "update_emails" BOOLEAN NOT NULL DEFAULT true;
