-- CreateTable
CREATE TABLE `User` (
    `id` VARCHAR(30) NOT NULL,
    `email` VARCHAR(191) NOT NULL,
    `displayName` VARCHAR(100) NOT NULL,
    `passwordHash` VARCHAR(255) NOT NULL,
    `queuePausedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `User_email_key`(`email`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `RefreshSession` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `tokenHash` VARCHAR(255) NOT NULL,
    `expiresAt` DATETIME(3) NOT NULL,
    `revokedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `RefreshSession_userId_expiresAt_idx`(`userId`, `expiresAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Project` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `deletedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Project_userId_deletedAt_updatedAt_idx`(`userId`, `deletedAt`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Canvas` (
    `id` VARCHAR(30) NOT NULL,
    `projectId` VARCHAR(30) NOT NULL,
    `revision` INTEGER NOT NULL DEFAULT 0,
    `graph` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Canvas_projectId_key`(`projectId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CanvasVersion` (
    `id` VARCHAR(30) NOT NULL,
    `canvasId` VARCHAR(30) NOT NULL,
    `version` INTEGER NOT NULL,
    `graph` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CanvasVersion_canvasId_version_key`(`canvasId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Asset` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `sourceProjectId` VARCHAR(30) NULL,
    `sourceRunId` VARCHAR(30) NULL,
    `sourceNodeRunId` VARCHAR(30) NULL,
    `kind` ENUM('IMAGE', 'AUDIO', 'VIDEO') NOT NULL,
    `status` ENUM('UPLOADING', 'VERIFYING', 'READY', 'FAILED', 'DELETED') NOT NULL DEFAULT 'UPLOADING',
    `sourceType` ENUM('UPLOAD', 'GENERATED') NOT NULL DEFAULT 'UPLOAD',
    `originalName` VARCHAR(255) NOT NULL,
    `mimeType` VARCHAR(127) NOT NULL,
    `size` BIGINT NOT NULL,
    `r2Key` VARCHAR(512) NOT NULL,
    `etag` VARCHAR(255) NULL,
    `metadata` JSON NULL,
    `failureReason` TEXT NULL,
    `deletedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Asset_r2Key_key`(`r2Key`),
    INDEX `Asset_userId_status_kind_createdAt_idx`(`userId`, `status`, `kind`, `createdAt`),
    INDEX `Asset_sourceProjectId_idx`(`sourceProjectId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AssetReference` (
    `id` VARCHAR(30) NOT NULL,
    `assetId` VARCHAR(30) NOT NULL,
    `canvasId` VARCHAR(30) NULL,
    `canvasVersionId` VARCHAR(30) NULL,
    `runId` VARCHAR(30) NULL,
    `nodeId` VARCHAR(128) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AssetReference_assetId_idx`(`assetId`),
    INDEX `AssetReference_canvasId_idx`(`canvasId`),
    INDEX `AssetReference_canvasVersionId_idx`(`canvasVersionId`),
    INDEX `AssetReference_runId_idx`(`runId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Batch` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `projectId` VARCHAR(30) NOT NULL,
    `status` ENUM('QUEUED', 'RUNNING', 'PAUSED', 'SUCCEEDED', 'PARTIAL', 'FAILED', 'CANCELLED') NOT NULL DEFAULT 'QUEUED',
    `variables` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Batch_userId_projectId_createdAt_idx`(`userId`, `projectId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Run` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `projectId` VARCHAR(30) NOT NULL,
    `canvasVersionId` VARCHAR(30) NOT NULL,
    `batchId` VARCHAR(30) NULL,
    `mode` ENUM('NODE', 'THROUGH', 'ALL', 'BATCH') NOT NULL DEFAULT 'ALL',
    `targetNodeId` VARCHAR(128) NULL,
    `status` ENUM('QUEUED', 'RUNNING', 'PAUSED', 'SUCCEEDED', 'FAILED', 'CANCELLED', 'NEEDS_REVIEW') NOT NULL DEFAULT 'QUEUED',
    `progress` INTEGER NOT NULL DEFAULT 0,
    `variables` JSON NULL,
    `inputSnapshot` JSON NOT NULL,
    `workerId` VARCHAR(100) NULL,
    `heartbeatAt` DATETIME(3) NULL,
    `attempt` INTEGER NOT NULL DEFAULT 1,
    `cancelRequestedAt` DATETIME(3) NULL,
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `errorCategory` VARCHAR(100) NULL,
    `errorMessage` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Run_status_createdAt_idx`(`status`, `createdAt`),
    INDEX `Run_userId_projectId_createdAt_idx`(`userId`, `projectId`, `createdAt`),
    INDEX `Run_heartbeatAt_idx`(`heartbeatAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `NodeRun` (
    `id` VARCHAR(30) NOT NULL,
    `runId` VARCHAR(30) NOT NULL,
    `nodeId` VARCHAR(128) NOT NULL,
    `nodeType` VARCHAR(64) NOT NULL,
    `status` ENUM('WAITING', 'SUBMITTING', 'RUNNING', 'SUCCEEDED', 'FAILED', 'BLOCKED', 'CANCELLED', 'NEEDS_REVIEW') NOT NULL DEFAULT 'WAITING',
    `attempt` INTEGER NOT NULL DEFAULT 1,
    `provider` VARCHAR(64) NULL,
    `providerTaskId` VARCHAR(255) NULL,
    `input` JSON NULL,
    `output` JSON NULL,
    `errorCategory` VARCHAR(100) NULL,
    `errorMessage` TEXT NULL,
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `heartbeatAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `NodeRun_runId_status_idx`(`runId`, `status`),
    INDEX `NodeRun_provider_providerTaskId_idx`(`provider`, `providerTaskId`),
    UNIQUE INDEX `NodeRun_runId_nodeId_attempt_key`(`runId`, `nodeId`, `attempt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Artifact` (
    `id` VARCHAR(30) NOT NULL,
    `runId` VARCHAR(30) NOT NULL,
    `nodeRunId` VARCHAR(30) NULL,
    `assetId` VARCHAR(30) NULL,
    `kind` ENUM('TEXT', 'JSON', 'IMAGE', 'AUDIO', 'VIDEO', 'FILE') NOT NULL,
    `name` VARCHAR(255) NOT NULL,
    `mimeType` VARCHAR(127) NOT NULL,
    `textContent` LONGTEXT NULL,
    `jsonContent` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `Artifact_runId_createdAt_idx`(`runId`, `createdAt`),
    INDEX `Artifact_nodeRunId_idx`(`nodeRunId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Skill` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `description` TEXT NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `Skill_userId_enabled_idx`(`userId`, `enabled`),
    UNIQUE INDEX `Skill_userId_name_key`(`userId`, `name`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SkillVersion` (
    `id` VARCHAR(30) NOT NULL,
    `skillId` VARCHAR(30) NOT NULL,
    `version` VARCHAR(64) NOT NULL,
    `sourceType` ENUM('ZIP', 'GIT') NOT NULL,
    `sourceUri` VARCHAR(1000) NULL,
    `sourceRevision` VARCHAR(255) NULL,
    `manifest` JSON NOT NULL,
    `promptTemplate` LONGTEXT NOT NULL,
    `checksum` VARCHAR(128) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `SkillVersion_skillId_version_key`(`skillId`, `version`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AuditLog` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NULL,
    `action` VARCHAR(100) NOT NULL,
    `entityType` VARCHAR(100) NOT NULL,
    `entityId` VARCHAR(128) NULL,
    `data` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `AuditLog_userId_createdAt_idx`(`userId`, `createdAt`),
    INDEX `AuditLog_entityType_entityId_idx`(`entityType`, `entityId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `RefreshSession` ADD CONSTRAINT `RefreshSession_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Project` ADD CONSTRAINT `Project_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Canvas` ADD CONSTRAINT `Canvas_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CanvasVersion` ADD CONSTRAINT `CanvasVersion_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Asset` ADD CONSTRAINT `Asset_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Asset` ADD CONSTRAINT `Asset_sourceProjectId_fkey` FOREIGN KEY (`sourceProjectId`) REFERENCES `Project`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Asset` ADD CONSTRAINT `Asset_sourceRunId_fkey` FOREIGN KEY (`sourceRunId`) REFERENCES `Run`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Asset` ADD CONSTRAINT `Asset_sourceNodeRunId_fkey` FOREIGN KEY (`sourceNodeRunId`) REFERENCES `NodeRun`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssetReference` ADD CONSTRAINT `AssetReference_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `Asset`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssetReference` ADD CONSTRAINT `AssetReference_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssetReference` ADD CONSTRAINT `AssetReference_canvasVersionId_fkey` FOREIGN KEY (`canvasVersionId`) REFERENCES `CanvasVersion`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AssetReference` ADD CONSTRAINT `AssetReference_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `Run`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Batch` ADD CONSTRAINT `Batch_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Batch` ADD CONSTRAINT `Batch_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Run` ADD CONSTRAINT `Run_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Run` ADD CONSTRAINT `Run_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Run` ADD CONSTRAINT `Run_canvasVersionId_fkey` FOREIGN KEY (`canvasVersionId`) REFERENCES `CanvasVersion`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Run` ADD CONSTRAINT `Run_batchId_fkey` FOREIGN KEY (`batchId`) REFERENCES `Batch`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `NodeRun` ADD CONSTRAINT `NodeRun_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `Run`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_runId_fkey` FOREIGN KEY (`runId`) REFERENCES `Run`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_nodeRunId_fkey` FOREIGN KEY (`nodeRunId`) REFERENCES `NodeRun`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Artifact` ADD CONSTRAINT `Artifact_assetId_fkey` FOREIGN KEY (`assetId`) REFERENCES `Asset`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Skill` ADD CONSTRAINT `Skill_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SkillVersion` ADD CONSTRAINT `SkillVersion_skillId_fkey` FOREIGN KEY (`skillId`) REFERENCES `Skill`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AuditLog` ADD CONSTRAINT `AuditLog_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
