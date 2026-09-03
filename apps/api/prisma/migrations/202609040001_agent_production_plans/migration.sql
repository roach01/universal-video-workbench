CREATE TABLE `AgentProductionPlan` (
  `id` VARCHAR(30) NOT NULL,
  `sessionId` VARCHAR(30) NOT NULL,
  `userId` VARCHAR(30) NOT NULL,
  `projectId` VARCHAR(30) NOT NULL,
  `canvasId` VARCHAR(30) NOT NULL,
  `previousPlanId` VARCHAR(30) NULL,
  `schemaVersion` VARCHAR(64) NOT NULL DEFAULT 'production-plan.v1',
  `revision` INTEGER NOT NULL,
  `state` VARCHAR(40) NOT NULL,
  `request` JSON NOT NULL,
  `baseline` JSON NOT NULL,
  `routing` JSON NOT NULL,
  `artifactRefs` JSON NOT NULL,
  `approvalIds` JSON NOT NULL,
  `reviewIds` JSON NOT NULL,
  `issueDispositions` JSON NOT NULL,
  `planHash` VARCHAR(64) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AgentRoleAssignment` (
  `id` VARCHAR(30) NOT NULL,
  `sessionId` VARCHAR(30) NOT NULL,
  `planId` VARCHAR(30) NOT NULL,
  `role` VARCHAR(40) NOT NULL,
  `required` BOOLEAN NOT NULL,
  `status` VARCHAR(24) NOT NULL,
  `reasonCodes` JSON NOT NULL,
  `inputArtifactIds` JSON NOT NULL,
  `inputHash` VARCHAR(64) NOT NULL,
  `outputKind` VARCHAR(40) NULL,
  `profileVersion` VARCHAR(64) NOT NULL,
  `taskPromptHash` VARCHAR(64) NOT NULL,
  `childThreadId` VARCHAR(255) NULL,
  `attempt` INTEGER NOT NULL DEFAULT 1,
  `errorCode` VARCHAR(100) NULL,
  `errorMessage` TEXT NULL,
  `startedAt` DATETIME(3) NULL,
  `finishedAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  `updatedAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AgentArtifact` (
  `id` VARCHAR(30) NOT NULL,
  `sessionId` VARCHAR(30) NOT NULL,
  `originPlanId` VARCHAR(30) NOT NULL,
  `artifactKey` VARCHAR(128) NOT NULL,
  `kind` VARCHAR(40) NOT NULL,
  `schemaVersion` VARCHAR(64) NOT NULL,
  `artifactVersion` INTEGER NOT NULL,
  `status` VARCHAR(24) NOT NULL,
  `authorRole` VARCHAR(40) NOT NULL,
  `authorThreadId` VARCHAR(255) NOT NULL,
  `assignmentId` VARCHAR(30) NULL,
  `basedOn` JSON NOT NULL,
  `content` JSON NOT NULL,
  `contentHash` VARCHAR(64) NOT NULL,
  `acceptedAt` DATETIME(3) NULL,
  `invalidatedAt` DATETIME(3) NULL,
  `invalidationReason` TEXT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AgentArtifactReview` (
  `id` VARCHAR(30) NOT NULL,
  `sessionId` VARCHAR(30) NOT NULL,
  `planId` VARCHAR(30) NOT NULL,
  `targetArtifactId` VARCHAR(30) NOT NULL,
  `targetContentHash` VARCHAR(64) NOT NULL,
  `reviewType` VARCHAR(40) NOT NULL,
  `reviewerRole` VARCHAR(40) NOT NULL,
  `reviewerThreadId` VARCHAR(255) NOT NULL,
  `verdict` VARCHAR(40) NOT NULL,
  `issues` JSON NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AgentPlanApproval` (
  `id` VARCHAR(30) NOT NULL,
  `sessionId` VARCHAR(30) NOT NULL,
  `planId` VARCHAR(30) NOT NULL,
  `userId` VARCHAR(30) NOT NULL,
  `targetKind` VARCHAR(40) NOT NULL,
  `targetId` VARCHAR(128) NOT NULL,
  `targetHash` VARCHAR(64) NOT NULL,
  `decision` VARCHAR(24) NOT NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE TABLE `AgentPlanCommit` (
  `id` VARCHAR(30) NOT NULL,
  `sessionId` VARCHAR(30) NOT NULL,
  `planId` VARCHAR(30) NOT NULL,
  `userId` VARCHAR(30) NOT NULL,
  `projectId` VARCHAR(30) NOT NULL,
  `canvasId` VARCHAR(30) NOT NULL,
  `requestId` VARCHAR(128) NOT NULL,
  `lease` INTEGER NOT NULL,
  `planHash` VARCHAR(64) NOT NULL,
  `compileHash` VARCHAR(64) NOT NULL,
  `baseRevision` INTEGER NOT NULL,
  `resultRevision` INTEGER NOT NULL,
  `operations` JSON NOT NULL,
  `idMap` JSON NOT NULL,
  `preview` JSON NOT NULL,
  `undoneAt` DATETIME(3) NULL,
  `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

CREATE UNIQUE INDEX `AgentProductionPlan_sessionId_revision_key` ON `AgentProductionPlan`(`sessionId`, `revision`);
CREATE INDEX `AgentProductionPlan_sessionId_state_updatedAt_idx` ON `AgentProductionPlan`(`sessionId`, `state`, `updatedAt`);
CREATE INDEX `AgentProductionPlan_sessionId_planHash_idx` ON `AgentProductionPlan`(`sessionId`, `planHash`);
CREATE INDEX `AgentProductionPlan_projectId_canvasId_createdAt_idx` ON `AgentProductionPlan`(`projectId`, `canvasId`, `createdAt`);
CREATE UNIQUE INDEX `AgentRoleAssignment_sessionId_childThreadId_key` ON `AgentRoleAssignment`(`sessionId`, `childThreadId`);
CREATE INDEX `AgentRoleAssignment_planId_role_status_idx` ON `AgentRoleAssignment`(`planId`, `role`, `status`);
CREATE INDEX `AgentRoleAssignment_sessionId_createdAt_idx` ON `AgentRoleAssignment`(`sessionId`, `createdAt`);
CREATE UNIQUE INDEX `AgentArtifact_sessionId_artifactKey_artifactVersion_key` ON `AgentArtifact`(`sessionId`, `artifactKey`, `artifactVersion`);
CREATE INDEX `AgentArtifact_sessionId_kind_status_createdAt_idx` ON `AgentArtifact`(`sessionId`, `kind`, `status`, `createdAt`);
CREATE INDEX `AgentArtifact_sessionId_contentHash_idx` ON `AgentArtifact`(`sessionId`, `contentHash`);
CREATE INDEX `AgentArtifact_originPlanId_idx` ON `AgentArtifact`(`originPlanId`);
CREATE INDEX `AgentArtifact_assignmentId_idx` ON `AgentArtifact`(`assignmentId`);
CREATE INDEX `AgentArtifactReview_sessionId_planId_createdAt_idx` ON `AgentArtifactReview`(`sessionId`, `planId`, `createdAt`);
CREATE INDEX `AgentArtifactReview_targetArtifactId_targetContentHash_idx` ON `AgentArtifactReview`(`targetArtifactId`, `targetContentHash`);
CREATE INDEX `AgentPlanApproval_sessionId_planId_createdAt_idx` ON `AgentPlanApproval`(`sessionId`, `planId`, `createdAt`);
CREATE INDEX `AgentPlanApproval_targetKind_targetId_targetHash_idx` ON `AgentPlanApproval`(`targetKind`, `targetId`, `targetHash`);
CREATE UNIQUE INDEX `AgentPlanCommit_sessionId_requestId_key` ON `AgentPlanCommit`(`sessionId`, `requestId`);
CREATE UNIQUE INDEX `AgentPlanCommit_canvasId_resultRevision_key` ON `AgentPlanCommit`(`canvasId`, `resultRevision`);
CREATE INDEX `AgentPlanCommit_planId_createdAt_idx` ON `AgentPlanCommit`(`planId`, `createdAt`);

ALTER TABLE `AgentProductionPlan` ADD CONSTRAINT `AgentProductionPlan_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProductionPlan` ADD CONSTRAINT `AgentProductionPlan_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProductionPlan` ADD CONSTRAINT `AgentProductionPlan_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProductionPlan` ADD CONSTRAINT `AgentProductionPlan_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProductionPlan` ADD CONSTRAINT `AgentProductionPlan_previousPlanId_fkey` FOREIGN KEY (`previousPlanId`) REFERENCES `AgentProductionPlan`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE `AgentRoleAssignment` ADD CONSTRAINT `AgentRoleAssignment_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentRoleAssignment` ADD CONSTRAINT `AgentRoleAssignment_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `AgentProductionPlan`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentArtifact` ADD CONSTRAINT `AgentArtifact_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentArtifactReview` ADD CONSTRAINT `AgentArtifactReview_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentArtifactReview` ADD CONSTRAINT `AgentArtifactReview_targetArtifactId_fkey` FOREIGN KEY (`targetArtifactId`) REFERENCES `AgentArtifact`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentPlanApproval` ADD CONSTRAINT `AgentPlanApproval_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentPlanCommit` ADD CONSTRAINT `AgentPlanCommit_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentPlanCommit` ADD CONSTRAINT `AgentPlanCommit_planId_fkey` FOREIGN KEY (`planId`) REFERENCES `AgentProductionPlan`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `AgentPlanCommit` ADD CONSTRAINT `AgentPlanCommit_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentPlanCommit` ADD CONSTRAINT `AgentPlanCommit_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentPlanCommit` ADD CONSTRAINT `AgentPlanCommit_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

DROP INDEX `Batch_userId_migration_idx` ON `Batch`;
DROP INDEX `Run_userId_migration_idx` ON `Run`;
DROP INDEX `AgentSession_userId_migration_idx` ON `AgentSession`;
