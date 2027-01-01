-- The AI provider the super admin chose, at most one row. No row: the environment settings apply.
-- Each provider's setup, its API key included, is kept sealed with APP_ENCRYPTION_KEY.
CREATE TABLE "ai_provider_settings" (
    "id" INTEGER NOT NULL DEFAULT 1,
    "provider" VARCHAR(20) NOT NULL,
    "google" TEXT,
    "anthropic" TEXT,
    "openai" TEXT,
    "azure_openai" TEXT,
    "updated_by_id" UUID,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ai_provider_settings_pkey" PRIMARY KEY ("id")
);
