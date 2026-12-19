-- Additive only: NOT NULL with a constant DEFAULT is metadata-only, so no rewrite and no backfill.
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "profile_visibility" AS ENUM ('PUBLIC', 'PRIVATE');

-- AlterTable
ALTER TABLE "app_user" ADD COLUMN     "bio" TEXT,
ADD COLUMN      "profile_visibility" "profile_visibility" NOT NULL DEFAULT 'PRIVATE';

-- Not modelled by Prisma (ADR 0024): the API validates too; the database is the last line.
ALTER TABLE "app_user" ADD CONSTRAINT "app_user_bio_length_check" CHECK (char_length("bio") BETWEEN 1 AND 300 AND "bio" ~ '\S');

RESET lock_timeout;
