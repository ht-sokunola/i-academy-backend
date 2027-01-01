-- Applicants no longer choose a password when they register (decision 45): anyone could type
-- someone else's address there, with a password of their own, and sign in as that person once
-- they were enrolled. Passwords already set that way cannot be told from honest ones, so every
-- student account that has not been let in yet loses its password. These people cannot sign in
-- today, and are emailed a link to choose a password when they are enrolled.
UPDATE "users" u
SET "password_hash" = '!no-password'
WHERE u."role" = 'STUDENT'
  AND (
    u."status" = 'PENDING'
    OR NOT EXISTS (SELECT 1 FROM "students" s WHERE s."user_id" = u."id")
  );
