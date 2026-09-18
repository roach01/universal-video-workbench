ALTER TABLE `TextProviderConfig` ADD COLUMN `audioModelIds` JSON NULL;
UPDATE `TextProviderConfig` SET `audioModelIds` = JSON_ARRAY() WHERE `audioModelIds` IS NULL;
ALTER TABLE `TextProviderConfig` MODIFY `audioModelIds` JSON NOT NULL DEFAULT ('[]');
