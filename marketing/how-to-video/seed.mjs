// Made-up chats for the pictures. Only for the scratch database; run by capture.mjs.
import { prisma } from "../../server/src/db/prisma.js";
if (!/howto_shots$/.test(process.env.DATABASE_URL ?? "")) throw new Error("Only the scratch database");
const [stage, email] = process.argv.slice(2);
if (stage === "reset") { await prisma.organization.deleteMany({}); process.exit(); }
const org = (await prisma.user.findUnique({ where: { email }, include: { organization: true } })).organization, organizationId = org.id;
if (stage === "included") await prisma.organization.update({ where: { id: org.id }, data: { accountType: "ai_included" } });
if (stage === "number") {
  const a = await prisma.whatsAppAccount.create({ data: { organizationId, name: "Bloom Salon", wabaId: "104200000000142", status: "ACTIVE" } });
  await prisma.whatsAppPhoneNumber.create({ data: { organizationId, whatsappAccountId: a.id, phoneNumberId: "105500000000142", displayPhoneNumber: "+1 555-010-0142", verifiedName: "Bloom Salon", status: process.argv[4] ?? "CONNECTED", providerMode: "meta" } });
}
if (stage === "active") await prisma.whatsAppPhoneNumber.updateMany({ where: { organizationId }, data: { status: "CONNECTED" } });
if (stage === "chat") {
  const n = await prisma.whatsAppPhoneNumber.findFirst({ where: { organizationId } });
  const c = await prisma.contact.create({ data: { organizationId, waId: "15550100177", phone: "+15550100177", name: "Maya", profileName: "Maya", lastSeenAt: new Date() } });
  const lines = [["inbound", "Hi! How much is a haircut?"], ["outbound", "Hi Maya! A haircut is $30 and takes about 45 minutes. Would you like to come in this week?"], ["inbound", "Are you open on Sunday?"], ["outbound", "We are closed on Sundays. We are open Monday to Saturday, 10 am to 7 pm. Does Saturday work for you?"], ["inbound", "Can I talk to a person please?"]];
  const now = Date.now(), cv = await prisma.conversation.create({ data: { organizationId, contactId: c.id, phoneNumberId: n.id, mode: "ai", lastMessageAt: new Date(now), lastMessagePreview: lines.at(-1)[1], unreadCount: 1 } });
  for (const [i, [direction, text]] of lines.entries()) { const at = new Date(now - (lines.length - i) * 20000); await prisma.message.create({ data: { organizationId, conversationId: cv.id, contactId: c.id, phoneNumberId: n.id, direction, type: "text", status: direction === "inbound" ? "received" : "read", text, timestamp: at, createdAt: at, sentAt: at, externalMessageId: `sample-${i}-${now}` } }); }
}
await prisma.$disconnect();
