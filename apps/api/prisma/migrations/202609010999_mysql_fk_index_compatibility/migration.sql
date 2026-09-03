-- MySQL 8.4 refuses to drop an index that currently backs a foreign key, even
-- when the same migration creates a replacement index immediately afterwards.
-- These temporary indexes keep the existing foreign keys covered while the
-- following multi-scene migration replaces its legacy composite indexes.
CREATE INDEX `Batch_userId_migration_idx` ON `Batch`(`userId`);
CREATE INDEX `Run_userId_migration_idx` ON `Run`(`userId`);
CREATE INDEX `AgentSession_userId_migration_idx` ON `AgentSession`(`userId`);
CREATE INDEX `AgentOperation_projectId_idx` ON `AgentOperation`(`projectId`);
