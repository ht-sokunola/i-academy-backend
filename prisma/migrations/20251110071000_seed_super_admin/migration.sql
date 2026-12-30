-- Ensure pgcrypto is available for bcrypt hashing (safe to run repeatedly)
-- CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Seed default Super Admin (id is stable for easy reference)
INSERT INTO "users" (
  "id",
  "email",
  "password_hash",
  "role",
  "status",
  "created_at",
  "updated_at"
) VALUES (
  '00000000-0000-0000-0000-000000000001',
  'superadmin@i-academy.com',
  '$2a$10$dnhz.t.rv1OPxNXymUzlrOqbSeU90QH5LBz5hVQ5yGVpp0fKbVpx2',
  'SUPER_ADMIN',
  'ACTIVE',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("email") DO NOTHING;

-- Ensure the profile exists for completeness
INSERT INTO "profiles" (
  "id",
  "user_id",
  "first_name",
  "last_name",
  "phone_number",
  "created_at",
  "updated_at"
) VALUES (
  '00000000-0000-0000-0000-000000000101',
  '00000000-0000-0000-0000-000000000001',
  'Super',
  'Admin',
  NULL,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("user_id") DO NOTHING;

