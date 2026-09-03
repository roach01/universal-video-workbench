ALTER TABLE "Project"
  ADD COLUMN "settingsRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "productionContext" JSONB;

DROP INDEX "Canvas_projectId_key";
ALTER TABLE "Canvas"
  ADD COLUMN "name" TEXT NOT NULL DEFAULT '默认场景',
  ADD COLUMN "sortOrder" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "productionContext" JSONB,
  ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "Canvas_projectId_deletedAt_sortOrder_idx" ON "Canvas"("projectId", "deletedAt", "sortOrder");

UPDATE "Project"
SET "productionContext" = '{"visualStyle":"","cameraLanguage":"","audioBaseline":"","qualityRules":"","negativePrompt":"","characters":[]}'::jsonb
WHERE "productionContext" IS NULL;
UPDATE "Canvas"
SET "productionContext" = '{"location":"","geo":"","lighting":"","axis":"","ambience":"","characterIds":[]}'::jsonb
WHERE "productionContext" IS NULL;
INSERT INTO "Canvas" ("id", "projectId", "name", "sortOrder", "revision", "productionContext", "graph", "createdAt", "updatedAt")
SELECT
  'scene_' || substr(md5(random()::text || clock_timestamp()::text || p."id"), 1, 23),
  p."id",
  '默认场景',
  0,
  0,
  '{"location":"","geo":"","lighting":"","axis":"","ambience":"","characterIds":[]}'::jsonb,
  '{"nodes":[],"edges":[],"groups":[],"viewport":{"x":0,"y":0,"zoom":1}}'::jsonb,
  CURRENT_TIMESTAMP,
  CURRENT_TIMESTAMP
FROM "Project" p
WHERE NOT EXISTS (SELECT 1 FROM "Canvas" c WHERE c."projectId" = p."id");

ALTER TABLE "CanvasVersion" ADD COLUMN "productionContext" JSONB;

ALTER TABLE "Batch" ADD COLUMN "canvasId" TEXT;
ALTER TABLE "Run" ADD COLUMN "canvasId" TEXT;
ALTER TABLE "AgentSession"
  ADD COLUMN "canvasId" TEXT,
  ADD COLUMN "snapshotProjectContext" JSONB,
  ADD COLUMN "snapshotSceneContext" JSONB,
  ADD COLUMN "startSettingsRevision" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "finalSettingsRevision" INTEGER;
ALTER TABLE "AgentOperation" ADD COLUMN "canvasId" TEXT;

UPDATE "Batch" b SET "canvasId" = c."id" FROM "Canvas" c WHERE c."projectId" = b."projectId";
UPDATE "Run" r SET "canvasId" = c."id" FROM "Canvas" c WHERE c."projectId" = r."projectId";
UPDATE "AgentSession" s SET "canvasId" = c."id" FROM "Canvas" c WHERE c."projectId" = s."projectId";
UPDATE "AgentOperation" o SET "canvasId" = c."id" FROM "Canvas" c WHERE c."projectId" = o."projectId";

ALTER TABLE "Batch" ALTER COLUMN "canvasId" SET NOT NULL;
ALTER TABLE "Run" ALTER COLUMN "canvasId" SET NOT NULL;
ALTER TABLE "AgentSession" ALTER COLUMN "canvasId" SET NOT NULL;
ALTER TABLE "AgentOperation" ALTER COLUMN "canvasId" SET NOT NULL;

DROP INDEX "Batch_userId_projectId_createdAt_idx";
CREATE INDEX "Batch_userId_projectId_canvasId_createdAt_idx" ON "Batch"("userId", "projectId", "canvasId", "createdAt");
DROP INDEX "Run_userId_projectId_createdAt_idx";
CREATE INDEX "Run_userId_projectId_canvasId_createdAt_idx" ON "Run"("userId", "projectId", "canvasId", "createdAt");
DROP INDEX "AgentSession_userId_projectId_createdAt_idx";
CREATE INDEX "AgentSession_userId_projectId_canvasId_createdAt_idx" ON "AgentSession"("userId", "projectId", "canvasId", "createdAt");
DROP INDEX "AgentOperation_projectId_resultRevision_key";
CREATE UNIQUE INDEX "AgentOperation_canvasId_resultRevision_key" ON "AgentOperation"("canvasId", "resultRevision");

ALTER TABLE "Batch" ADD CONSTRAINT "Batch_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "Run" ADD CONSTRAINT "Run_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AgentSession" ADD CONSTRAINT "AgentSession_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentOperation" ADD CONSTRAINT "AgentOperation_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
