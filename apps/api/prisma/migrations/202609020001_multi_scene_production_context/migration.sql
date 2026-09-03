-- Project and scene production settings
ALTER TABLE `Project`
  ADD COLUMN `settingsRevision` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `productionContext` JSON NULL;

ALTER TABLE `Canvas`
  ADD COLUMN `name` VARCHAR(120) NOT NULL DEFAULT '默认场景',
  ADD COLUMN `sortOrder` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `productionContext` JSON NULL,
  ADD COLUMN `deletedAt` DATETIME(3) NULL;

UPDATE `Project`
SET `productionContext` = JSON_OBJECT(
  'visualStyle', '', 'cameraLanguage', '', 'audioBaseline', '',
  'qualityRules', '', 'negativePrompt', '', 'characters', JSON_ARRAY()
)
WHERE `productionContext` IS NULL;
UPDATE `Canvas`
SET `productionContext` = JSON_OBJECT(
  'location', '', 'geo', '', 'lighting', '', 'axis', '', 'ambience', '', 'characterIds', JSON_ARRAY()
)
WHERE `productionContext` IS NULL;
INSERT INTO `Canvas` (`id`, `projectId`, `name`, `sortOrder`, `revision`, `productionContext`, `graph`, `createdAt`, `updatedAt`)
SELECT
  CONCAT('scene_', LEFT(REPLACE(UUID(), '-', ''), 23)),
  p.`id`,
  '默认场景',
  0,
  0,
  JSON_OBJECT('location', '', 'geo', '', 'lighting', '', 'axis', '', 'ambience', '', 'characterIds', JSON_ARRAY()),
  JSON_OBJECT('nodes', JSON_ARRAY(), 'edges', JSON_ARRAY(), 'groups', JSON_ARRAY(), 'viewport', JSON_OBJECT('x', 0, 'y', 0, 'zoom', 1)),
  CURRENT_TIMESTAMP(3),
  CURRENT_TIMESTAMP(3)
FROM `Project` p
WHERE NOT EXISTS (SELECT 1 FROM `Canvas` c WHERE c.`projectId` = p.`id`);
CREATE INDEX `Canvas_projectId_deletedAt_sortOrder_idx` ON `Canvas`(`projectId`, `deletedAt`, `sortOrder`);
DROP INDEX `Canvas_projectId_key` ON `Canvas`;

ALTER TABLE `CanvasVersion` ADD COLUMN `productionContext` JSON NULL;

-- Bind every execution and Agent record to one scene.
ALTER TABLE `Batch` ADD COLUMN `canvasId` VARCHAR(30) NULL;
ALTER TABLE `Run` ADD COLUMN `canvasId` VARCHAR(30) NULL;
ALTER TABLE `AgentSession`
  ADD COLUMN `canvasId` VARCHAR(30) NULL,
  ADD COLUMN `snapshotProjectContext` JSON NULL,
  ADD COLUMN `snapshotSceneContext` JSON NULL,
  ADD COLUMN `startSettingsRevision` INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN `finalSettingsRevision` INTEGER NULL;
ALTER TABLE `AgentOperation` ADD COLUMN `canvasId` VARCHAR(30) NULL;

UPDATE `Batch` b JOIN `Canvas` c ON c.`projectId` = b.`projectId` SET b.`canvasId` = c.`id`;
UPDATE `Run` r JOIN `Canvas` c ON c.`projectId` = r.`projectId` SET r.`canvasId` = c.`id`;
UPDATE `AgentSession` s JOIN `Canvas` c ON c.`projectId` = s.`projectId` SET s.`canvasId` = c.`id`;
UPDATE `AgentOperation` o JOIN `Canvas` c ON c.`projectId` = o.`projectId` SET o.`canvasId` = c.`id`;

ALTER TABLE `Batch` MODIFY `canvasId` VARCHAR(30) NOT NULL;
ALTER TABLE `Run` MODIFY `canvasId` VARCHAR(30) NOT NULL;
ALTER TABLE `AgentSession` MODIFY `canvasId` VARCHAR(30) NOT NULL;
ALTER TABLE `AgentOperation` MODIFY `canvasId` VARCHAR(30) NOT NULL;

DROP INDEX `Batch_userId_projectId_createdAt_idx` ON `Batch`;
CREATE INDEX `Batch_userId_projectId_canvasId_createdAt_idx` ON `Batch`(`userId`, `projectId`, `canvasId`, `createdAt`);
DROP INDEX `Run_userId_projectId_createdAt_idx` ON `Run`;
CREATE INDEX `Run_userId_projectId_canvasId_createdAt_idx` ON `Run`(`userId`, `projectId`, `canvasId`, `createdAt`);
DROP INDEX `AgentSession_userId_projectId_createdAt_idx` ON `AgentSession`;
CREATE INDEX `AgentSession_userId_projectId_canvasId_createdAt_idx` ON `AgentSession`(`userId`, `projectId`, `canvasId`, `createdAt`);
DROP INDEX `AgentOperation_projectId_resultRevision_key` ON `AgentOperation`;
CREATE UNIQUE INDEX `AgentOperation_canvasId_resultRevision_key` ON `AgentOperation`(`canvasId`, `resultRevision`);

ALTER TABLE `Batch` ADD CONSTRAINT `Batch_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Run` ADD CONSTRAINT `Run_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AgentSession` ADD CONSTRAINT `AgentSession_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentOperation` ADD CONSTRAINT `AgentOperation_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
