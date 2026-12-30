-- CreateTable
CREATE TABLE "application_nonce_tokens" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "token" TEXT NOT NULL,
    "cohort_id" UUID NOT NULL,
    "form_id" UUID NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "application_nonce_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "application_nonce_tokens_token_key" ON "application_nonce_tokens"("token");

-- CreateIndex
CREATE INDEX "application_nonce_tokens_user_id_idx" ON "application_nonce_tokens"("user_id");

-- AddForeignKey
ALTER TABLE "application_nonce_tokens" ADD CONSTRAINT "application_nonce_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_nonce_tokens" ADD CONSTRAINT "application_nonce_tokens_cohort_id_fkey" FOREIGN KEY ("cohort_id") REFERENCES "cohorts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "application_nonce_tokens" ADD CONSTRAINT "application_nonce_tokens_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "application_forms"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
