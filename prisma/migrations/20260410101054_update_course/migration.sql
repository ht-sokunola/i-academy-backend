-- CreateEnum
CREATE TYPE "ContentType" AS ENUM ('TEXT', 'VIDEO', 'AUDIO', 'FILE');

-- CreateTable
CREATE TABLE "course_module_contents" (
    "id" UUID NOT NULL,
    "module_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "content_type" "ContentType" NOT NULL,
    "content_url" TEXT,

    CONSTRAINT "course_module_contents_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "course_module_contents_module_id_title_key" ON "course_module_contents"("module_id", "title");

-- AddForeignKey
ALTER TABLE "course_module_contents" ADD CONSTRAINT "course_module_contents_module_id_fkey" FOREIGN KEY ("module_id") REFERENCES "course_modules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
