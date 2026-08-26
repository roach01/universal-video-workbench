-- CreateTable
CREATE TABLE `ComfyUiConfig` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `serverUrl` VARCHAR(1000) NOT NULL,
    `workflow` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `ComfyUiConfig_userId_name_key`(`userId`, `name`),
    INDEX `ComfyUiConfig_userId_updatedAt_idx`(`userId`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `ComfyUiConfig` ADD CONSTRAINT `ComfyUiConfig_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
