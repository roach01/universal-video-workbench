ALTER TABLE `TextProviderConfig`
    ADD COLUMN `visionModelIds` JSON NULL;

UPDATE `TextProviderConfig`
SET `visionModelIds` = JSON_ARRAY()
WHERE `visionModelIds` IS NULL;

ALTER TABLE `TextProviderConfig`
    MODIFY `visionModelIds` JSON NOT NULL;

ALTER TABLE `TextProviderConfig`
    DROP COLUMN `supportsVision`;
