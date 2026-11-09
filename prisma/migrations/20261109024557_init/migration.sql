-- CreateEnum
CREATE TYPE "Role" AS ENUM ('FINANCE', 'MANAGER', 'READ_ONLY');

-- CreateEnum
CREATE TYPE "Program" AS ENUM ('ADP', 'ODSP', 'ONTARIO_WORKS', 'PRIVATE_INSURANCE', 'OTHER');

-- CreateEnum
CREATE TYPE "CalcKind" AS ENUM ('PERCENTAGE', 'FIXED_PER_UNIT', 'TIERED');

-- CreateEnum
CREATE TYPE "SubmissionStatus" AS ENUM ('PENDING', 'SUBMITTED', 'APPROVED', 'COLLECTED', 'REJECTED', 'WRITTEN_OFF');

-- CreateEnum
CREATE TYPE "ReportKind" AS ENUM ('FUNDING_BY_PROGRAM', 'FUNDING_BY_DATE', 'OUTSTANDING_RECEIVABLES', 'GOVERNMENT_PROGRAM_CLAIMS', 'AUDIT_LOG');

-- CreateEnum
CREATE TYPE "ConnectorKind" AS ENUM ('QBO', 'XERO', 'HUBSPOT', 'KLAVIYO', 'MICROSOFT_365', 'GA4', 'META_ADS', 'GOOGLE_ADS');

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "shop" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "isOnline" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT,
    "expires" TIMESTAMP(3),
    "accessToken" TEXT NOT NULL,
    "userId" BIGINT,
    "firstName" TEXT,
    "lastName" TEXT,
    "email" TEXT,
    "accountOwner" BOOLEAN NOT NULL DEFAULT false,
    "locale" TEXT,
    "collaborator" BOOLEAN DEFAULT false,
    "emailVerified" BOOLEAN DEFAULT false,
    "refreshToken" TEXT,
    "refreshTokenExpires" TIMESTAMP(3),

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Shop" (
    "id" TEXT NOT NULL,
    "shopifyDomain" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "active" BOOLEAN NOT NULL DEFAULT true,

    CONSTRAINT "Shop_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffUser" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "shopifyStaffId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT,
    "role" "Role" NOT NULL DEFAULT 'READ_ONLY',
    "locationIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundingRule" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "program" "Program" NOT NULL,
    "name" TEXT NOT NULL,
    "priority" INTEGER NOT NULL DEFAULT 100,
    "effectiveFrom" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "effectiveTo" TIMESTAMP(3),
    "scope" JSONB NOT NULL,
    "calcKind" "CalcKind" NOT NULL,
    "calcPercentage" DECIMAL(6,3),
    "calcFixedPerUnit" DECIMAL(12,2),
    "calcTiered" JSONB,
    "maxPerUnit" DECIMAL(12,2),
    "maxPerOrder" DECIMAL(12,2),
    "maxPerClientPerYear" DECIMAL(12,2),
    "requiresApprovalNum" BOOLEAN NOT NULL DEFAULT true,
    "requiresClientNum" BOOLEAN NOT NULL DEFAULT true,
    "requiresCaseWorker" BOOLEAN NOT NULL DEFAULT false,
    "requiresNotes" BOOLEAN NOT NULL DEFAULT false,
    "explanationTemplate" TEXT NOT NULL,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FundingRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundingSubmission" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "shopifyOrderId" TEXT NOT NULL,
    "shopifyOrderName" TEXT NOT NULL,
    "orderCreatedAt" TIMESTAMP(3) NOT NULL,
    "orderTotal" DECIMAL(12,2) NOT NULL,
    "locationId" TEXT,
    "posTerminal" TEXT,
    "customerShopifyId" TEXT,
    "customerName" TEXT,
    "customerEmail" TEXT,
    "customerPhone" TEXT,
    "program" "Program" NOT NULL,
    "fundingAmount" DECIMAL(12,2) NOT NULL,
    "percentage" DECIMAL(6,3) NOT NULL,
    "approvalNumber" TEXT NOT NULL,
    "clientNumber" TEXT NOT NULL,
    "caseWorker" TEXT,
    "notes" TEXT,
    "lineBreakdown" JSONB,
    "ruleId" TEXT,
    "offlineCalc" BOOLEAN NOT NULL DEFAULT false,
    "createdByStaffId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "SubmissionStatus" NOT NULL DEFAULT 'PENDING',
    "submittedAt" TIMESTAMP(3),
    "approvedAt" TIMESTAMP(3),
    "collectedAt" TIMESTAMP(3),
    "collectedAmount" DECIMAL(12,2),
    "rejectedAt" TIMESTAMP(3),
    "writtenOffAt" TIMESTAMP(3),
    "writeOffReason" TEXT,
    "refundedAmount" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "issueFlags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "deletedAt" TIMESTAMP(3),

    CONSTRAINT "FundingSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FundingStatusEvent" (
    "id" TEXT NOT NULL,
    "submissionId" TEXT NOT NULL,
    "fromStatus" "SubmissionStatus",
    "toStatus" "SubmissionStatus" NOT NULL,
    "amount" DECIMAL(12,2),
    "reason" TEXT,
    "actorStaffId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FundingStatusEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "actorStaffId" TEXT,
    "entityType" TEXT NOT NULL,
    "entityId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "reason" TEXT,
    "ipHash" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ReportRun" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "kind" "ReportKind" NOT NULL,
    "params" JSONB NOT NULL,
    "fileUrl" TEXT,
    "rowCount" INTEGER,
    "requestedBy" TEXT,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,

    CONSTRAINT "ReportRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FeatureFlag" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FeatureFlag_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Connector" (
    "id" TEXT NOT NULL,
    "shopId" TEXT NOT NULL,
    "kind" "ConnectorKind" NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB NOT NULL,
    "lastSyncAt" TIMESTAMP(3),
    "lastError" TEXT,

    CONSTRAINT "Connector_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Session_shop_idx" ON "Session"("shop");

-- CreateIndex
CREATE UNIQUE INDEX "Shop_shopifyDomain_key" ON "Shop"("shopifyDomain");

-- CreateIndex
CREATE INDEX "Shop_shopifyDomain_idx" ON "Shop"("shopifyDomain");

-- CreateIndex
CREATE INDEX "StaffUser_shopId_idx" ON "StaffUser"("shopId");

-- CreateIndex
CREATE UNIQUE INDEX "StaffUser_shopId_shopifyStaffId_key" ON "StaffUser"("shopId", "shopifyStaffId");

-- CreateIndex
CREATE INDEX "FundingRule_shopId_program_active_idx" ON "FundingRule"("shopId", "program", "active");

-- CreateIndex
CREATE INDEX "FundingRule_shopId_effectiveFrom_effectiveTo_idx" ON "FundingRule"("shopId", "effectiveFrom", "effectiveTo");

-- CreateIndex
CREATE UNIQUE INDEX "FundingRule_shopId_externalId_version_key" ON "FundingRule"("shopId", "externalId", "version");

-- CreateIndex
CREATE INDEX "FundingSubmission_shopId_status_idx" ON "FundingSubmission"("shopId", "status");

-- CreateIndex
CREATE INDEX "FundingSubmission_shopId_program_status_idx" ON "FundingSubmission"("shopId", "program", "status");

-- CreateIndex
CREATE INDEX "FundingSubmission_shopId_createdAt_idx" ON "FundingSubmission"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "FundingSubmission_shopId_collectedAt_idx" ON "FundingSubmission"("shopId", "collectedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FundingSubmission_shopId_shopifyOrderId_key" ON "FundingSubmission"("shopId", "shopifyOrderId");

-- CreateIndex
CREATE INDEX "FundingStatusEvent_submissionId_createdAt_idx" ON "FundingStatusEvent"("submissionId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_shopId_entityType_entityId_idx" ON "AuditLog"("shopId", "entityType", "entityId");

-- CreateIndex
CREATE INDEX "AuditLog_shopId_createdAt_idx" ON "AuditLog"("shopId", "createdAt");

-- CreateIndex
CREATE INDEX "ReportRun_shopId_kind_requestedAt_idx" ON "ReportRun"("shopId", "kind", "requestedAt");

-- CreateIndex
CREATE UNIQUE INDEX "FeatureFlag_shopId_key_key" ON "FeatureFlag"("shopId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Connector_shopId_kind_key" ON "Connector"("shopId", "kind");

-- AddForeignKey
ALTER TABLE "StaffUser" ADD CONSTRAINT "StaffUser_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingRule" ADD CONSTRAINT "FundingRule_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingSubmission" ADD CONSTRAINT "FundingSubmission_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingSubmission" ADD CONSTRAINT "FundingSubmission_ruleId_fkey" FOREIGN KEY ("ruleId") REFERENCES "FundingRule"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingStatusEvent" ADD CONSTRAINT "FundingStatusEvent_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "FundingSubmission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FundingStatusEvent" ADD CONSTRAINT "FundingStatusEvent_actorStaffId_fkey" FOREIGN KEY ("actorStaffId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorStaffId_fkey" FOREIGN KEY ("actorStaffId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ReportRun" ADD CONSTRAINT "ReportRun_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FeatureFlag" ADD CONSTRAINT "FeatureFlag_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Connector" ADD CONSTRAINT "Connector_shopId_fkey" FOREIGN KEY ("shopId") REFERENCES "Shop"("id") ON DELETE CASCADE ON UPDATE CASCADE;
