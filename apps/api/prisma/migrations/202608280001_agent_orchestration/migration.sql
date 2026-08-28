-- CreateTable
CREATE TABLE `AgentProviderSetting` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `modelId` VARCHAR(255) NULL,
    `reasoningEffort` VARCHAR(32) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AgentProviderSetting_userId_key`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AgentSession` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `projectId` VARCHAR(30) NOT NULL,
    `status` ENUM('QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING', 'STOPPING', 'STOPPED', 'SUCCEEDED', 'FAILED') NOT NULL DEFAULT 'QUEUED',
    `prompt` LONGTEXT NOT NULL,
    `snapshotGraph` JSON NOT NULL,
    `startRevision` INTEGER NOT NULL,
    `finalRevision` INTEGER NULL,
    `lease` INTEGER NOT NULL DEFAULT 1,
    `nextEventSeq` INTEGER NOT NULL DEFAULT 1,
    `modelId` VARCHAR(255) NOT NULL,
    `reasoningEffort` VARCHAR(32) NOT NULL,
    `directorThreadId` VARCHAR(255) NULL,
    `storyThreadId` VARCHAR(255) NULL,
    `architectThreadId` VARCHAR(255) NULL,
    `reviewerThreadId` VARCHAR(255) NULL,
    `warnings` JSON NULL,
    `errorCode` VARCHAR(100) NULL,
    `errorMessage` TEXT NULL,
    `startedAt` DATETIME(3) NULL,
    `finishedAt` DATETIME(3) NULL,
    `undoneAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `AgentSession_userId_projectId_createdAt_idx`(`userId`, `projectId`, `createdAt`),
    INDEX `AgentSession_status_updatedAt_idx`(`status`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AgentProjectLock` (
    `projectId` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `sessionId` VARCHAR(30) NOT NULL,
    `lease` INTEGER NOT NULL DEFAULT 1,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AgentProjectLock_sessionId_key`(`sessionId`),
    INDEX `AgentProjectLock_userId_updatedAt_idx`(`userId`, `updatedAt`),
    PRIMARY KEY (`projectId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AgentOperation` (
    `id` VARCHAR(30) NOT NULL,
    `sessionId` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `projectId` VARCHAR(30) NOT NULL,
    `requestId` VARCHAR(128) NOT NULL,
    `lease` INTEGER NOT NULL,
    `baseRevision` INTEGER NOT NULL,
    `resultRevision` INTEGER NOT NULL,
    `operations` JSON NOT NULL,
    `idMap` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AgentOperation_sessionId_requestId_key`(`sessionId`, `requestId`),
    UNIQUE INDEX `AgentOperation_projectId_resultRevision_key`(`projectId`, `resultRevision`),
    INDEX `AgentOperation_sessionId_createdAt_idx`(`sessionId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AgentEvent` (
    `id` VARCHAR(30) NOT NULL,
    `sessionId` VARCHAR(30) NOT NULL,
    `seq` INTEGER NOT NULL,
    `type` VARCHAR(64) NOT NULL,
    `payload` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `AgentEvent_sessionId_seq_key`(`sessionId`, `seq`),
    INDEX `AgentEvent_sessionId_createdAt_idx`(`sessionId`, `createdAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AgentProviderSetting` ADD CONSTRAINT `AgentProviderSetting_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentSession` ADD CONSTRAINT `AgentSession_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentSession` ADD CONSTRAINT `AgentSession_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProjectLock` ADD CONSTRAINT `AgentProjectLock_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProjectLock` ADD CONSTRAINT `AgentProjectLock_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentProjectLock` ADD CONSTRAINT `AgentProjectLock_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentOperation` ADD CONSTRAINT `AgentOperation_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentOperation` ADD CONSTRAINT `AgentOperation_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentOperation` ADD CONSTRAINT `AgentOperation_projectId_fkey` FOREIGN KEY (`projectId`) REFERENCES `Project`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `AgentEvent` ADD CONSTRAINT `AgentEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `AgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
