-- Security remediation (S1): the 20251110071000_seed_super_admin migration shipped a
-- hardcoded bcrypt hash, identical across every deployment and offline-crackable.
--
-- Neutralise it: replace the hash with a value that can never satisfy bcrypt.compare
-- (so the known password stops working everywhere) and lock the account, which routes
-- the operator through the password-reset email flow (auth.service.resetPassword unlocks
-- a LOCKED account on success).
--
-- The WHERE guard scopes this to accounts still carrying the seeded hash, so any
-- deployment where the super admin has already rotated their password is left untouched.
UPDATE "users"
SET
  "password_hash" = '!locked-pending-reset',
  "status" = 'LOCKED',
  "updated_at" = CURRENT_TIMESTAMP
WHERE "email" = 'superadmin@i-academy.com'
  AND "password_hash" = '$2a$10$dnhz.t.rv1OPxNXymUzlrOqbSeU90QH5LBz5hVQ5yGVpp0fKbVpx2';
