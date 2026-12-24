/**
 * Operator tool for data deletion requests. Shows what it would delete; add
 * --yes to delete it for good.
 *
 *   npm run data:delete -- org <organization slug> [--yes]
 *   npm run data:delete -- contact <phone | @username | instagram id> [organization slug] [--yes]
 */
import { prisma } from "../src/db/prisma.js";
import { deleteContactData, deleteOrganizationData, findContacts } from "../src/services/privacy/index.js";

const args = process.argv.slice(2);
const confirmed = args.includes("--yes");
const [kind, value, slug] = args.filter((arg) => arg !== "--yes");

async function run() {
  if (kind === "org" && value) {
    const organization = await prisma.organization.findUnique({
      where: { slug: value },
      include: { _count: { select: { users: true, contacts: true, messages: true } } },
    });
    if (!organization) throw new Error(`No organization "${value}"`);
    console.log(organization.name, organization._count);
    if (confirmed) console.log("Deleted.", await deleteOrganizationData({ organizationId: organization.id }));
  } else if (kind === "contact" && value) {
    const organization = slug ? await prisma.organization.findUnique({ where: { slug } }) : null;
    if (slug && !organization) throw new Error(`No organization "${slug}"`);
    const contacts = await findContacts({ value, organizationId: organization?.id });
    if (!contacts.length) return console.log("No matching contact.");
    for (const contact of contacts) {
      console.log(`${contact.organization.slug}: ${contact.name ?? contact.profileName ?? "no name"}, ${contact._count.messages} messages`);
      if (confirmed) {
        const counts = await deleteContactData({ organizationId: contact.organizationId, contactId: contact.id });
        console.log("Deleted.", counts);
      }
    }
  } else {
    throw new Error("Usage: npm run data:delete -- org <slug> | contact <phone or @username> [slug] [--yes]");
  }
  if (!confirmed) console.log("Nothing deleted. Add --yes to delete this for good.");
}

await run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
await prisma.$disconnect();
