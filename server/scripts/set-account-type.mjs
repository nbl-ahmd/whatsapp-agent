/**
 * Operator tool: npm run account:set -- <organization slug> <byok|managed>
 * "managed" lets that business use this server's own Meta and AI keys.
 */
import { prisma } from "../src/db/prisma.js";

const [slug, accountType] = process.argv.slice(2);
if (!slug || !["byok", "managed"].includes(accountType)) {
  const all = await prisma.organization.findMany({
    select: { slug: true, plan: true, accountType: true, managedRequestedAt: true },
    orderBy: { managedRequestedAt: { sort: "asc", nulls: "last" } },
  });
  console.log("Usage: npm run account:set -- <slug> <byok|managed>");
  console.table(all);
  process.exitCode = 1;
} else {
  await prisma.organization.update({ where: { slug }, data: { accountType } });
  console.log(`${slug} is now ${accountType}`);
}
await prisma.$disconnect();
