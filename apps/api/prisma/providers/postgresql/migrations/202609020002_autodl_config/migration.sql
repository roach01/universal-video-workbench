-- CreateTable
CREATE TABLE "AutoDlConfig" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "apiTokenCiphertext" TEXT NOT NULL,
    "apiTokenIv" TEXT NOT NULL,
    "apiTokenAuthTag" TEXT NOT NULL,
    "apiTokenHint" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AutoDlConfig_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AutoDlConfig_userId_key" ON "AutoDlConfig"("userId");

-- CreateIndex
CREATE INDEX "AutoDlConfig_userId_enabled_idx" ON "AutoDlConfig"("userId", "enabled");

-- AddForeignKey
ALTER TABLE "AutoDlConfig" ADD CONSTRAINT "AutoDlConfig_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
