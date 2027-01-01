-- CreateTable
CREATE TABLE "WhatsAppFlow" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "metaFlowId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'custom',
    "mapping" JSONB NOT NULL DEFAULT '[]',
    "sendToCrm" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "WhatsAppFlow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FlowSubmission" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "contactId" TEXT NOT NULL,
    "conversationId" TEXT,
    "metaFlowId" TEXT,
    "templateName" TEXT,
    "token" TEXT NOT NULL,
    "answers" JSONB,
    "messageId" TEXT,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "FlowSubmission_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "WhatsAppFlow_organizationId_metaFlowId_key" ON "WhatsAppFlow"("organizationId", "metaFlowId");

-- CreateIndex
CREATE UNIQUE INDEX "FlowSubmission_token_key" ON "FlowSubmission"("token");

-- CreateIndex
CREATE INDEX "FlowSubmission_organizationId_completedAt_idx" ON "FlowSubmission"("organizationId", "completedAt");

-- CreateIndex
CREATE INDEX "FlowSubmission_contactId_idx" ON "FlowSubmission"("contactId");

-- AddForeignKey
ALTER TABLE "WhatsAppFlow" ADD CONSTRAINT "WhatsAppFlow_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowSubmission" ADD CONSTRAINT "FlowSubmission_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowSubmission" ADD CONSTRAINT "FlowSubmission_contactId_fkey" FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FlowSubmission" ADD CONSTRAINT "FlowSubmission_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "Conversation"("id") ON DELETE SET NULL ON UPDATE CASCADE;
