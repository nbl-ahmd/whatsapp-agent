/** Operator tool: npm run plan:set -- <organization slug> <plan> */
import { prisma } from "../src/db/prisma.js";
import { PLANS } from "../src/services/plans/index.js";

const [slug, plan] = process.argv.slice(2);
if (!slug || !Object.hasOwn(PLANS, plan ?? "")) {
  const all = await prisma.organization.findMany({ select: { slug: true, plan: true } });
  console.log(`Usage: npm run plan:set -- <slug> <${Object.keys(PLANS).join("|")}>`);
  console.table(all);
  process.exitCode = 1;
} else {
  await prisma.organization.update({ where: { slug }, data: { plan } });
  console.log(`${slug} is now on the ${plan} plan`);
}
await prisma.$disconnect();
