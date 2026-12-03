ALTER TABLE "EventSettings" DROP CONSTRAINT "EventSettings_photoLimit_check";
ALTER TABLE "EventSettings" ADD CHECK ("photoLimit" BETWEEN 1 AND 15);
ALTER TABLE "TurnSettings"
  ADD COLUMN "startsAt" TIMESTAMP(3),
  ADD COLUMN "title" TEXT,
  ADD COLUMN "photoLimit" INTEGER NOT NULL DEFAULT 10 CHECK ("photoLimit" BETWEEN 1 AND 15),
  ADD CHECK ("startsAt" IS NULL OR "startsAt" < "endsAt");
