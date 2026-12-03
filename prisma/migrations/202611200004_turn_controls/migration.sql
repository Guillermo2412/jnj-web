ALTER TABLE "Participation" ADD COLUMN "turnId" TEXT;
CREATE INDEX "Participation_turnId_receivedAt_idx" ON "Participation"("turnId", "receivedAt");
ALTER TABLE "EventSettings" ADD COLUMN "generalUploads" BOOLEAN NOT NULL DEFAULT TRUE;
CREATE TABLE "TurnSettings" (
    "id" TEXT PRIMARY KEY,
    "paused" BOOLEAN NOT NULL DEFAULT FALSE,
    "endsAt" TIMESTAMP(3) NOT NULL
);
