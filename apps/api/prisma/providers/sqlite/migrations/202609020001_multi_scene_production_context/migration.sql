ALTER TABLE "Project" ADD COLUMN "settingsRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Project" ADD COLUMN "productionContext" JSONB;

DROP INDEX "Canvas_projectId_key";
ALTER TABLE "Canvas" ADD COLUMN "name" TEXT NOT NULL DEFAULT '默认场景';
ALTER TABLE "Canvas" ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "Canvas" ADD COLUMN "productionContext" JSONB;
ALTER TABLE "Canvas" ADD COLUMN "deletedAt" DATETIME;
CREATE INDEX "Canvas_projectId_deletedAt_sortOrder_idx" ON "Canvas"("projectId", "deletedAt", "sortOrder");

UPDATE "Project"
SET "productionContext" = '{"visualStyle":"","cameraLanguage":"","audioBaseline":"","qualityRules":"","negativePrompt":"","characters":[]}'
WHERE "productionContext" IS NULL;
UPDATE "Canvas"
SET "productionContext" = '{"location":"","geo":"","lighting":"","axis":"","ambience":"","characterIds":[]}'
WHERE "productionContext" IS NULL;
INSERT INTO "Canvas" ("id", "projectId", "name", "sortOrder", "revision", "productionContext", "graph", "createdAt", "updatedAt")
SELECT
  'scene_' || substr(lower(hex(randomblob(16))), 1, 23),
  p."id",
  '默认场景',
  0,
  0,
  '{"location":"","geo":"","lighting":"","axis":"","ambience":"","characterIds":[]}',
  '{"nodes":[],"edges":[],"groups":[],"viewport":{"x":0,"y":0,"zoom":1}}',
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Project" p
WHERE NOT EXISTS (SELECT 1 FROM "Canvas" c WHERE c."projectId" = p."id");

ALTER TABLE "CanvasVersion" ADD COLUMN "productionContext" JSONB;

ALTER TABLE "Batch" ADD COLUMN "canvasId" TEXT REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Run" ADD COLUMN "canvasId" TEXT REFERENCES "Canvas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AgentSession" ADD COLUMN "canvasId" TEXT REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentSession" ADD COLUMN "snapshotProjectContext" JSONB;
ALTER TABLE "AgentSession" ADD COLUMN "snapshotSceneContext" JSONB;
ALTER TABLE "AgentSession" ADD COLUMN "startSettingsRevision" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "AgentSession" ADD COLUMN "finalSettingsRevision" INTEGER;
ALTER TABLE "AgentOperation" ADD COLUMN "canvasId" TEXT REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;

UPDATE "Batch" SET "canvasId" = (SELECT "id" FROM "Canvas" WHERE "Canvas"."projectId" = "Batch"."projectId" LIMIT 1);
UPDATE "Run" SET "canvasId" = (SELECT "id" FROM "Canvas" WHERE "Canvas"."projectId" = "Run"."projectId" LIMIT 1);
UPDATE "AgentSession" SET "canvasId" = (SELECT "id" FROM "Canvas" WHERE "Canvas"."projectId" = "AgentSession"."projectId" LIMIT 1);
UPDATE "AgentOperation" SET "canvasId" = (SELECT "id" FROM "Canvas" WHERE "Canvas"."projectId" = "AgentOperation"."projectId" LIMIT 1);

DROP INDEX "Batch_userId_projectId_createdAt_idx";
CREATE INDEX "Batch_userId_projectId_canvasId_createdAt_idx" ON "Batch"("userId", "projectId", "canvasId", "createdAt");
DROP INDEX "Run_userId_projectId_createdAt_idx";
CREATE INDEX "Run_userId_projectId_canvasId_createdAt_idx" ON "Run"("userId", "projectId", "canvasId", "createdAt");
DROP INDEX "AgentSession_userId_projectId_createdAt_idx";
CREATE INDEX "AgentSession_userId_projectId_canvasId_createdAt_idx" ON "AgentSession"("userId", "projectId", "canvasId", "createdAt");
DROP INDEX "AgentOperation_projectId_resultRevision_key";
CREATE UNIQUE INDEX "AgentOperation_canvasId_resultRevision_key" ON "AgentOperation"("canvasId", "resultRevision");

-- SQLite cannot promote an added column to NOT NULL without rebuilding the table.
-- These triggers preserve the required invariant for all new writes after backfill.
CREATE TRIGGER "Batch_canvasId_required_insert" BEFORE INSERT ON "Batch" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'Batch.canvasId is required'); END;
CREATE TRIGGER "Batch_canvasId_required_update" BEFORE UPDATE OF "canvasId" ON "Batch" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'Batch.canvasId is required'); END;
CREATE TRIGGER "Run_canvasId_required_insert" BEFORE INSERT ON "Run" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'Run.canvasId is required'); END;
CREATE TRIGGER "Run_canvasId_required_update" BEFORE UPDATE OF "canvasId" ON "Run" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'Run.canvasId is required'); END;
CREATE TRIGGER "AgentSession_canvasId_required_insert" BEFORE INSERT ON "AgentSession" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'AgentSession.canvasId is required'); END;
CREATE TRIGGER "AgentSession_canvasId_required_update" BEFORE UPDATE OF "canvasId" ON "AgentSession" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'AgentSession.canvasId is required'); END;
CREATE TRIGGER "AgentOperation_canvasId_required_insert" BEFORE INSERT ON "AgentOperation" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'AgentOperation.canvasId is required'); END;
CREATE TRIGGER "AgentOperation_canvasId_required_update" BEFORE UPDATE OF "canvasId" ON "AgentOperation" WHEN NEW."canvasId" IS NULL BEGIN SELECT RAISE(ABORT, 'AgentOperation.canvasId is required'); END;
