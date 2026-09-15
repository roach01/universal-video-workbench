-- CreateTable
CREATE TABLE "CanvasMutation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "canvasId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "baseRevision" INTEGER NOT NULL,
    "revision" INTEGER NOT NULL,
    "result" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CanvasMutation_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CanvasAgentSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "canvasId" TEXT NOT NULL,
    "brain" JSONB NOT NULL,
    "selection" JSONB NOT NULL,
    "rootThreadId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'IDLE',
    "epoch" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "CanvasAgentSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CanvasAgentSession_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CanvasAgentThread" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "parentThreadId" TEXT,
    "name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'IDLE',
    "turnId" TEXT,
    CONSTRAINT "CanvasAgentThread_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "CanvasAgentSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CanvasAgentQuestion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "threadId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "epoch" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "payload" JSONB NOT NULL,
    "answers" JSONB,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CanvasAgentQuestion_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "CanvasAgentSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CanvasAgentEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "sessionId" TEXT NOT NULL,
    "threadId" TEXT,
    "type" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CanvasAgentEvent_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "CanvasAgentSession" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE INDEX "CanvasMutation_canvasId_revision_idx" ON "CanvasMutation"("canvasId", "revision");

-- CreateIndex
CREATE UNIQUE INDEX "CanvasMutation_canvasId_requestId_key" ON "CanvasMutation"("canvasId", "requestId");

-- CreateIndex
CREATE INDEX "CanvasAgentSession_userId_canvasId_updatedAt_idx" ON "CanvasAgentSession"("userId", "canvasId", "updatedAt");

-- CreateIndex
CREATE INDEX "CanvasAgentThread_sessionId_idx" ON "CanvasAgentThread"("sessionId");

-- CreateIndex
CREATE UNIQUE INDEX "CanvasAgentQuestion_sessionId_itemId_key" ON "CanvasAgentQuestion"("sessionId", "itemId");

-- CreateIndex
CREATE INDEX "CanvasAgentEvent_sessionId_id_idx" ON "CanvasAgentEvent"("sessionId", "id");
