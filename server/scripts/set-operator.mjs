/** Operator tool: npm run operator:set -- <email> [remove]. Lets that person open Admin, for every business. */
import { prisma } from "../src/db/prisma.js";
import { setOperator } from "../src/services/operator/index.js";

const [email, action] = process.argv.slice(2);
if (!email) {
  console.log("Usage: npm run operator:set -- <email> [remove]");
  console.table(await prisma.user.findMany({ where: { isOperator: true }, select: { email: true } }));
} else {
  try {
    await setOperator({ email, isOperator: action !== "remove" });
    console.log(`${email} ${action === "remove" ? "can no longer" : "can now"} open Admin`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
await prisma.$disconnect();
