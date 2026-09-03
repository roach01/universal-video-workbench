-- CreateTable
CREATE TABLE `AutoDlConfig` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `apiTokenCiphertext` TEXT NOT NULL,
    `apiTokenIv` VARCHAR(32) NOT NULL,
    `apiTokenAuthTag` VARCHAR(32) NOT NULL,
    `apiTokenHint` VARCHAR(16) NOT NULL,
    `enabled` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AutoDlConfig_userId_key`(`userId`),
    INDEX `AutoDlConfig_userId_enabled_idx`(`userId`, `enabled`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AutoDlConfig` ADD CONSTRAINT `AutoDlConfig_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
