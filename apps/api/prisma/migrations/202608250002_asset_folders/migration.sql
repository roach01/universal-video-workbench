-- CreateTable
CREATE TABLE `AssetFolder` (
    `id` VARCHAR(30) NOT NULL,
    `userId` VARCHAR(30) NOT NULL,
    `kind` ENUM('IMAGE', 'AUDIO', 'VIDEO') NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `AssetFolder_userId_kind_name_key`(`userId`, `kind`, `name`),
    INDEX `AssetFolder_userId_kind_updatedAt_idx`(`userId`, `kind`, `updatedAt`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AlterTable
ALTER TABLE `Asset` ADD COLUMN `folderId` VARCHAR(30) NULL;
CREATE INDEX `Asset_folderId_idx` ON `Asset`(`folderId`);

-- Create one useful folder per media kind for existing users.
INSERT INTO `AssetFolder` (`id`, `userId`, `kind`, `name`, `createdAt`, `updatedAt`)
SELECT CONCAT('af_', SUBSTRING(MD5(CONCAT(`id`, ':IMAGE')), 1, 24)), `id`, 'IMAGE', '图片', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3) FROM `User`
UNION ALL
SELECT CONCAT('af_', SUBSTRING(MD5(CONCAT(`id`, ':AUDIO')), 1, 24)), `id`, 'AUDIO', '音频', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3) FROM `User`
UNION ALL
SELECT CONCAT('af_', SUBSTRING(MD5(CONCAT(`id`, ':VIDEO')), 1, 24)), `id`, 'VIDEO', '视频', CURRENT_TIMESTAMP(3), CURRENT_TIMESTAMP(3) FROM `User`;

-- Place existing assets into their matching default folder.
UPDATE `Asset` AS asset
INNER JOIN `AssetFolder` AS folder ON folder.`userId` = asset.`userId` AND folder.`kind` = asset.`kind`
SET asset.`folderId` = folder.`id`
WHERE folder.`name` IN ('图片', '音频', '视频');

-- AddForeignKey
ALTER TABLE `AssetFolder` ADD CONSTRAINT `AssetFolder_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE `Asset` ADD CONSTRAINT `Asset_folderId_fkey` FOREIGN KEY (`folderId`) REFERENCES `AssetFolder`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
