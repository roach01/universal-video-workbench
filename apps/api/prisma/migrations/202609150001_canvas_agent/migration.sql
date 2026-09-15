-- CreateTable
CREATE TABLE `CanvasMutation` (
    `id` VARCHAR(30) NOT NULL,
    `canvasId` VARCHAR(30) NOT NULL,
    `requestId` VARCHAR(128) NOT NULL,
    `inputHash` VARCHAR(64) NOT NULL,
    `baseRevision` INTEGER NOT NULL,
    `revision` INTEGER NOT NULL,
    `result` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CanvasMutation_canvasId_revision_idx`(`canvasId`, `revision`),
    UNIQUE INDEX `CanvasMutation_canvasId_requestId_key`(`canvasId`, `requestId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CanvasAgentSession` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `canvasId` VARCHAR(30) NOT NULL,
    `brain` JSON NOT NULL,
    `selection` JSON NOT NULL,
    `rootThreadId` VARCHAR(191) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'IDLE',
    `epoch` INTEGER NOT NULL DEFAULT 0,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `CanvasAgentSession_userId_canvasId_updatedAt_idx`(`userId`, `canvasId`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CanvasAgentThread` (
    `id` VARCHAR(191) NOT NULL,
    `sessionId` VARCHAR(30) NOT NULL,
    `parentThreadId` VARCHAR(191) NULL,
    `name` VARCHAR(191) NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'IDLE',
    `turnId` VARCHAR(191) NULL,

    INDEX `CanvasAgentThread_sessionId_idx`(`sessionId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CanvasAgentQuestion` (
    `id` VARCHAR(30) NOT NULL,
    `sessionId` VARCHAR(30) NOT NULL,
    `threadId` VARCHAR(191) NOT NULL,
    `itemId` VARCHAR(191) NOT NULL,
    `epoch` INTEGER NOT NULL,
    `status` VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    `payload` JSON NOT NULL,
    `answers` JSON NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    UNIQUE INDEX `CanvasAgentQuestion_sessionId_itemId_key`(`sessionId`, `itemId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CanvasAgentEvent` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `sessionId` VARCHAR(30) NOT NULL,
    `threadId` VARCHAR(191) NULL,
    `type` VARCHAR(64) NOT NULL,
    `data` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CanvasAgentEvent_sessionId_id_idx`(`sessionId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `CanvasMutation` ADD CONSTRAINT `CanvasMutation_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CanvasAgentSession` ADD CONSTRAINT `CanvasAgentSession_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CanvasAgentSession` ADD CONSTRAINT `CanvasAgentSession_canvasId_fkey` FOREIGN KEY (`canvasId`) REFERENCES `Canvas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CanvasAgentThread` ADD CONSTRAINT `CanvasAgentThread_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `CanvasAgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CanvasAgentQuestion` ADD CONSTRAINT `CanvasAgentQuestion_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `CanvasAgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CanvasAgentEvent` ADD CONSTRAINT `CanvasAgentEvent_sessionId_fkey` FOREIGN KEY (`sessionId`) REFERENCES `CanvasAgentSession`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
