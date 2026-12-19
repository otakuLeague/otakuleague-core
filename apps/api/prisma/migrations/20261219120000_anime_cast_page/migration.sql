-- CreateTable
CREATE TABLE "anime_cast_page" (
    "anime_id" UUID NOT NULL,
    "part" TEXT NOT NULL,
    "page" INTEGER NOT NULL,
    "fetched_at" TIMESTAMPTZ(3) NOT NULL,
    "has_next_page" BOOLEAN NOT NULL,
    "voice_count" INTEGER NOT NULL,
    "entries" JSONB NOT NULL,

    CONSTRAINT "anime_cast_page_pkey" PRIMARY KEY ("anime_id","part","page")
);

-- AddForeignKey
ALTER TABLE "anime_cast_page" ADD CONSTRAINT "anime_cast_page_anime_id_fkey" FOREIGN KEY ("anime_id") REFERENCES "anime"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ADR 0025: at most 200 pages per part; part is the staff or one language's voices.
ALTER TABLE "anime_cast_page" ADD CONSTRAINT "anime_cast_page_page_check" CHECK ("page" BETWEEN 1 AND 200);
ALTER TABLE "anime_cast_page" ADD CONSTRAINT "anime_cast_page_part_check"
  CHECK ("part" IN ('staff', 'voices:JAPANESE', 'voices:ENGLISH', 'voices:KOREAN', 'voices:ITALIAN', 'voices:SPANISH', 'voices:PORTUGUESE', 'voices:FRENCH', 'voices:GERMAN', 'voices:HEBREW', 'voices:HUNGARIAN'));
ALTER TABLE "anime_cast_page" ADD CONSTRAINT "anime_cast_page_voice_count_check" CHECK ("voice_count" >= 0);
