-- CreateEnum
CREATE TYPE "AgentSessionStatus" AS ENUM ('QUEUED', 'PLANNING', 'RUNNING', 'REVIEWING', 'STOPPING', 'STOPPED', 'SUCCEEDED', 'FAILED');

-- CreateTable
CREATE TABLE "AgentProviderSetting" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "modelId" TEXT,
    "reasoningEffort" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentProviderSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentSession" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "status" "AgentSessionStatus" NOT NULL DEFAULT 'QUEUED',
    "prompt" TEXT NOT NULL,
    "snapshotGraph" JSONB NOT NULL,
    "startRevision" INTEGER NOT NULL,
    "finalRevision" INTEGER,
    "lease" INTEGER NOT NULL DEFAULT 1,
    "nextEventSeq" INTEGER NOT NULL DEFAULT 1,
    "modelId" TEXT NOT NULL,
    "reasoningEffort" TEXT NOT NULL,
    "directorThreadId" TEXT,
    "storyThreadId" TEXT,
    "architectThreadId" TEXT,
    "reviewerThreadId" TEXT,
    "warnings" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "undoneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentSession_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentProjectLock" (
    "projectId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "lease" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AgentProjectLock_pkey" PRIMARY KEY ("projectId")
);

CREATE TABLE "AgentOperation" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "lease" INTEGER NOT NULL,
    "baseRevision" INTEGER NOT NULL,
    "resultRevision" INTEGER NOT NULL,
    "operations" JSONB NOT NULL,
    "idMap" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentOperation_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentEvent" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "seq" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AgentEvent_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AgentProviderSetting_userId_key" ON "AgentProviderSetting"("userId");
CREATE INDEX "AgentSession_userId_projectId_createdAt_idx" ON "AgentSession"("userId", "projectId", "createdAt");
CREATE INDEX "AgentSession_status_updatedAt_idx" ON "AgentSession"("status", "updatedAt");
CREATE UNIQUE INDEX "AgentProjectLock_sessionId_key" ON "AgentProjectLock"("sessionId");
CREATE INDEX "AgentProjectLock_userId_updatedAt_idx" ON "AgentProjectLock"("userId", "updatedAt");
CREATE UNIQUE INDEX "AgentOperation_sessionId_requestId_key" ON "AgentOperation"("sessionId", "requestId");
CREATE UNIQUE INDEX "AgentOperation_projectId_resultRevision_key" ON "AgentOperation"("projectId", "resultRevision");
CREATE INDEX "AgentOperation_sessionId_createdAt_idx" ON "AgentOperation"("sessionId", "createdAt");
CREATE UNIQUE INDEX "AgentEvent_sessionId_seq_key" ON "AgentEvent"("sessionId", "seq");
CREATE INDEX "AgentEvent_sessionId_createdAt_idx" ON "AgentEvent"("sessionId", "createdAt");

ALTER TABLE "AgentProviderSetting" ADD CONSTRAINT "AgentProviderSetting_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentSession" ADD CONSTRAINT "AgentSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentSession" ADD CONSTRAINT "AgentSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProjectLock" ADD CONSTRAINT "AgentProjectLock_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProjectLock" ADD CONSTRAINT "AgentProjectLock_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProjectLock" ADD CONSTRAINT "AgentProjectLock_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentOperation" ADD CONSTRAINT "AgentOperation_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentOperation" ADD CONSTRAINT "AgentOperation_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentOperation" ADD CONSTRAINT "AgentOperation_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentEvent" ADD CONSTRAINT "AgentEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
