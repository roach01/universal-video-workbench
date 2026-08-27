-- CreateTable
CREATE TABLE `TextProviderConfig` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `kind` VARCHAR(32) NOT NULL,
    `baseUrl` VARCHAR(1000) NOT NULL,
    `apiKeyCiphertext` TEXT NOT NULL,
    `apiKeyIv` VARCHAR(32) NOT NULL,
    `apiKeyAuthTag` VARCHAR(32) NOT NULL,
    `apiKeyHint` VARCHAR(16) NOT NULL,
    `discoveredModels` JSON NOT NULL,
    `manualModels` JSON NOT NULL,
    `modelsFetchedAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `TextProviderConfig_userId_name_key`(`userId`, `name`),
    INDEX `TextProviderConfig_userId_updatedAt_idx`(`userId`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `TextProviderConfig` ADD CONSTRAINT `TextProviderConfig_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
