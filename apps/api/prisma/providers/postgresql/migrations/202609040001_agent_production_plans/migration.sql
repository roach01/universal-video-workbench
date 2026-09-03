CREATE TABLE "AgentProductionPlan" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "canvasId" TEXT NOT NULL,
  "previousPlanId" TEXT,
  "schemaVersion" TEXT NOT NULL DEFAULT 'production-plan.v1',
  "revision" INTEGER NOT NULL,
  "state" TEXT NOT NULL,
  "request" JSONB NOT NULL,
  "baseline" JSONB NOT NULL,
  "routing" JSONB NOT NULL,
  "artifactRefs" JSONB NOT NULL,
  "approvalIds" JSONB NOT NULL,
  "reviewIds" JSONB NOT NULL,
  "issueDispositions" JSONB NOT NULL,
  "planHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentProductionPlan_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentRoleAssignment" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "required" BOOLEAN NOT NULL,
  "status" TEXT NOT NULL,
  "reasonCodes" JSONB NOT NULL,
  "inputArtifactIds" JSONB NOT NULL,
  "inputHash" TEXT NOT NULL,
  "outputKind" TEXT,
  "profileVersion" TEXT NOT NULL,
  "taskPromptHash" TEXT NOT NULL,
  "childThreadId" TEXT,
  "attempt" INTEGER NOT NULL DEFAULT 1,
  "errorCode" TEXT,
  "errorMessage" TEXT,
  "startedAt" TIMESTAMP(3),
  "finishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "AgentRoleAssignment_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentArtifact" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "originPlanId" TEXT NOT NULL,
  "artifactKey" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "schemaVersion" TEXT NOT NULL,
  "artifactVersion" INTEGER NOT NULL,
  "status" TEXT NOT NULL,
  "authorRole" TEXT NOT NULL,
  "authorThreadId" TEXT NOT NULL,
  "assignmentId" TEXT,
  "basedOn" JSONB NOT NULL,
  "content" JSONB NOT NULL,
  "contentHash" TEXT NOT NULL,
  "acceptedAt" TIMESTAMP(3),
  "invalidatedAt" TIMESTAMP(3),
  "invalidationReason" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentArtifact_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentArtifactReview" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "targetArtifactId" TEXT NOT NULL,
  "targetContentHash" TEXT NOT NULL,
  "reviewType" TEXT NOT NULL,
  "reviewerRole" TEXT NOT NULL,
  "reviewerThreadId" TEXT NOT NULL,
  "verdict" TEXT NOT NULL,
  "issues" JSONB NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentArtifactReview_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentPlanApproval" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "targetKind" TEXT NOT NULL,
  "targetId" TEXT NOT NULL,
  "targetHash" TEXT NOT NULL,
  "decision" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentPlanApproval_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AgentPlanCommit" (
  "id" TEXT NOT NULL,
  "sessionId" TEXT NOT NULL,
  "planId" TEXT NOT NULL,
  "userId" TEXT NOT NULL,
  "projectId" TEXT NOT NULL,
  "canvasId" TEXT NOT NULL,
  "requestId" TEXT NOT NULL,
  "lease" INTEGER NOT NULL,
  "planHash" TEXT NOT NULL,
  "compileHash" TEXT NOT NULL,
  "baseRevision" INTEGER NOT NULL,
  "resultRevision" INTEGER NOT NULL,
  "operations" JSONB NOT NULL,
  "idMap" JSONB NOT NULL,
  "preview" JSONB NOT NULL,
  "undoneAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AgentPlanCommit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AgentProductionPlan_sessionId_revision_key" ON "AgentProductionPlan"("sessionId", "revision");
CREATE INDEX "AgentProductionPlan_sessionId_state_updatedAt_idx" ON "AgentProductionPlan"("sessionId", "state", "updatedAt");
CREATE INDEX "AgentProductionPlan_sessionId_planHash_idx" ON "AgentProductionPlan"("sessionId", "planHash");
CREATE INDEX "AgentProductionPlan_projectId_canvasId_createdAt_idx" ON "AgentProductionPlan"("projectId", "canvasId", "createdAt");
CREATE UNIQUE INDEX "AgentRoleAssignment_sessionId_childThreadId_key" ON "AgentRoleAssignment"("sessionId", "childThreadId");
CREATE INDEX "AgentRoleAssignment_planId_role_status_idx" ON "AgentRoleAssignment"("planId", "role", "status");
CREATE INDEX "AgentRoleAssignment_sessionId_createdAt_idx" ON "AgentRoleAssignment"("sessionId", "createdAt");
CREATE UNIQUE INDEX "AgentArtifact_sessionId_artifactKey_artifactVersion_key" ON "AgentArtifact"("sessionId", "artifactKey", "artifactVersion");
CREATE INDEX "AgentArtifact_sessionId_kind_status_createdAt_idx" ON "AgentArtifact"("sessionId", "kind", "status", "createdAt");
CREATE INDEX "AgentArtifact_sessionId_contentHash_idx" ON "AgentArtifact"("sessionId", "contentHash");
CREATE INDEX "AgentArtifact_originPlanId_idx" ON "AgentArtifact"("originPlanId");
CREATE INDEX "AgentArtifact_assignmentId_idx" ON "AgentArtifact"("assignmentId");
CREATE INDEX "AgentArtifactReview_sessionId_planId_createdAt_idx" ON "AgentArtifactReview"("sessionId", "planId", "createdAt");
CREATE INDEX "AgentArtifactReview_targetArtifactId_targetContentHash_idx" ON "AgentArtifactReview"("targetArtifactId", "targetContentHash");
CREATE INDEX "AgentPlanApproval_sessionId_planId_createdAt_idx" ON "AgentPlanApproval"("sessionId", "planId", "createdAt");
CREATE INDEX "AgentPlanApproval_targetKind_targetId_targetHash_idx" ON "AgentPlanApproval"("targetKind", "targetId", "targetHash");
CREATE UNIQUE INDEX "AgentPlanCommit_sessionId_requestId_key" ON "AgentPlanCommit"("sessionId", "requestId");
CREATE UNIQUE INDEX "AgentPlanCommit_canvasId_resultRevision_key" ON "AgentPlanCommit"("canvasId", "resultRevision");
CREATE INDEX "AgentPlanCommit_planId_createdAt_idx" ON "AgentPlanCommit"("planId", "createdAt");
CREATE INDEX "AgentOperation_projectId_idx" ON "AgentOperation"("projectId");

ALTER TABLE "AgentProductionPlan" ADD CONSTRAINT "AgentProductionPlan_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProductionPlan" ADD CONSTRAINT "AgentProductionPlan_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProductionPlan" ADD CONSTRAINT "AgentProductionPlan_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProductionPlan" ADD CONSTRAINT "AgentProductionPlan_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentProductionPlan" ADD CONSTRAINT "AgentProductionPlan_previousPlanId_fkey" FOREIGN KEY ("previousPlanId") REFERENCES "AgentProductionPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AgentRoleAssignment" ADD CONSTRAINT "AgentRoleAssignment_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentRoleAssignment" ADD CONSTRAINT "AgentRoleAssignment_planId_fkey" FOREIGN KEY ("planId") REFERENCES "AgentProductionPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentArtifact" ADD CONSTRAINT "AgentArtifact_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentArtifactReview" ADD CONSTRAINT "AgentArtifactReview_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentArtifactReview" ADD CONSTRAINT "AgentArtifactReview_targetArtifactId_fkey" FOREIGN KEY ("targetArtifactId") REFERENCES "AgentArtifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPlanApproval" ADD CONSTRAINT "AgentPlanApproval_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPlanCommit" ADD CONSTRAINT "AgentPlanCommit_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "AgentSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPlanCommit" ADD CONSTRAINT "AgentPlanCommit_planId_fkey" FOREIGN KEY ("planId") REFERENCES "AgentProductionPlan"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AgentPlanCommit" ADD CONSTRAINT "AgentPlanCommit_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPlanCommit" ADD CONSTRAINT "AgentPlanCommit_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AgentPlanCommit" ADD CONSTRAINT "AgentPlanCommit_canvasId_fkey" FOREIGN KEY ("canvasId") REFERENCES "Canvas"("id") ON DELETE CASCADE ON UPDATE CASCADE;
