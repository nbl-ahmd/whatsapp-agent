/**
 * Operator tool: npm run account:set -- <organization slug> <byok|ai_included|managed>
 * "ai_included" lets that business use this server's AI key, with its own Meta
 * app. "managed" lets it use the server's Meta keys as well.
 */
import { prisma } from "../src/db/prisma.js";
import { ACCOUNT_TYPE } from "../src/services/settings/index.js";

const types = Object.values(ACCOUNT_TYPE);
const [slug, accountType] = process.argv.slice(2);
if (!slug || !types.includes(accountType)) {
  const all = await prisma.organization.findMany({
    select: { slug: true, plan: true, accountType: true, managedRequestedAt: true, settings: true },
    orderBy: { createdAt: "desc" },
  });
  console.log(`Usage: npm run account:set -- <slug> <${types.join("|")}>`);
  console.table(
    all.map(({ settings, managedRequestedAt, ...row }) => ({
      ...row,
      wantsOurAi: settings?.aiRequestedAt?.slice(0, 10) ?? "",
      wantsManaged: managedRequestedAt?.toISOString().slice(0, 10) ?? "",
    })),
  );
  process.exitCode = 1;
} else {
  // The last AI test was made with other keys, so it no longer says anything.
  const count = await prisma.$executeRaw`
    UPDATE "Organization"
    SET "accountType" = ${accountType}, "settings" = COALESCE("settings", '{}'::jsonb) - 'aiTestFailed', "updatedAt" = now()
    WHERE "slug" = ${slug}
  `;
  if (count) console.log(`${slug} is now ${accountType}`);
  else {
    console.error(`No business with the slug "${slug}"`);
    process.exitCode = 1;
  }
}
await prisma.$disconnect();
