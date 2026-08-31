ALTER TABLE "TextProviderConfig"
    ADD COLUMN "visionModelIds" JSONB NOT NULL DEFAULT '[]';

ALTER TABLE "TextProviderConfig"
    DROP COLUMN "supportsVision";
