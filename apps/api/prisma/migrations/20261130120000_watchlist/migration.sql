-- New tables only; the foreign keys lock anime and app_user briefly: fail fast instead of queueing.
SET lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "watchlist_status" AS ENUM ('WATCHING', 'COMPLETED', 'ON_HOLD', 'DROPPED', 'PLANNED');

-- CreateTable
CREATE TABLE "watchlist_entry" (
    "user_id" UUID NOT NULL,
    "anime_id" UUID NOT NULL,
    "status" "watchlist_status" NOT NULL,
    "episodes_watched" INTEGER NOT NULL,
    "score" SMALLINT,
    "favourite" BOOLEAN NOT NULL,
    "started_on" DATE,
    "finished_on" DATE,
    "created_at" TIMESTAMPTZ(3) NOT NULL,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "watchlist_entry_pkey" PRIMARY KEY ("user_id","anime_id")
);

-- CreateTable
CREATE TABLE "watchlist_activity" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "anime_id" UUID NOT NULL,
    "from_status" "watchlist_status",
    "to_status" "watchlist_status" NOT NULL,
    "occurred_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "watchlist_activity_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "watchlist_entry_anime_id_idx" ON "watchlist_entry"("anime_id");

-- CreateIndex
CREATE INDEX "watchlist_activity_user_id_occurred_at_idx" ON "watchlist_activity"("user_id", "occurred_at");

-- AddForeignKey
ALTER TABLE "watchlist_entry" ADD CONSTRAINT "watchlist_entry_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "watchlist_entry" ADD CONSTRAINT "watchlist_entry_anime_id_fkey" FOREIGN KEY ("anime_id") REFERENCES "anime"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "watchlist_activity" ADD CONSTRAINT "watchlist_activity_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "app_user"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Not modelled by Prisma (ADR 0022): the API validates these too; the database is the last line.
ALTER TABLE "watchlist_entry" ADD CONSTRAINT "watchlist_entry_episodes_watched_check" CHECK ("episodes_watched" BETWEEN 0 AND 10000);
ALTER TABLE "watchlist_entry" ADD CONSTRAINT "watchlist_entry_score_check" CHECK ("score" BETWEEN 1 AND 10);
ALTER TABLE "watchlist_entry" ADD CONSTRAINT "watchlist_entry_dates_check" CHECK ("finished_on" >= "started_on");
ALTER TABLE "watchlist_activity" ADD CONSTRAINT "watchlist_activity_status_change_check" CHECK ("from_status" IS DISTINCT FROM "to_status");
