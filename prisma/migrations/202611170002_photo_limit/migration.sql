CREATE TABLE "EventSettings" (
    "id" INTEGER NOT NULL DEFAULT 1 PRIMARY KEY CHECK ("id" = 1),
    "photoLimit" INTEGER NOT NULL DEFAULT 1 CHECK ("photoLimit" BETWEEN 1 AND 10)
);

INSERT INTO "EventSettings" ("id", "photoLimit") VALUES (1, 1);

CREATE UNIQUE INDEX "Participation_browserId_requestKey_key" ON "Participation"("browserId", "requestKey");
DROP INDEX "Participation_browserId_key";
