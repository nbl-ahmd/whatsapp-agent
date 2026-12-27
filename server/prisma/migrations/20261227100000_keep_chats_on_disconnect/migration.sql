-- Disconnecting a WhatsApp number must keep its chats and messages.
ALTER TABLE "Conversation" DROP CONSTRAINT "Conversation_phoneNumberId_fkey",
  ADD CONSTRAINT "Conversation_phoneNumberId_fkey" FOREIGN KEY ("phoneNumberId") REFERENCES "WhatsAppPhoneNumber"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "Message" DROP CONSTRAINT "Message_phoneNumberId_fkey",
  ADD CONSTRAINT "Message_phoneNumberId_fkey" FOREIGN KEY ("phoneNumberId") REFERENCES "WhatsAppPhoneNumber"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- A row still belongs to one account, except a WhatsApp chat whose number is gone.
ALTER TABLE "Conversation" DROP CONSTRAINT "Conversation_one_account",
  ADD CONSTRAINT "Conversation_one_account" CHECK (
    ("phoneNumberId" IS NULL) <> ("instagramAccountId" IS NULL)
    OR ("channel" = 'whatsapp' AND "phoneNumberId" IS NULL AND "instagramAccountId" IS NULL)
  );

ALTER TABLE "Message" DROP CONSTRAINT "Message_one_account",
  ADD CONSTRAINT "Message_one_account" CHECK (
    ("phoneNumberId" IS NULL) <> ("instagramAccountId" IS NULL)
    OR ("channel" = 'whatsapp' AND "phoneNumberId" IS NULL AND "instagramAccountId" IS NULL)
  );
