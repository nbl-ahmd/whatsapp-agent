import test, { after } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../src/db/prisma.js";
import { describeNow } from "../src/lib/timezone.js";
import { buildSystemContent } from "../src/services/ai/agent.js";
import { updateOrganization } from "../src/services/organizations/service.js";

after(async () => {
  await prisma.$disconnect();
});

test("the date is written in the business's own time zone", () => {
  const now = new Date("2026-12-27T19:30:00Z");
  const india = describeNow({ timezone: "Asia/Kolkata", now });
  assert.match(india, /Now: Monday 28 December 2026, 01:00 \(Asia\/Kolkata\)/);
  assert.match(india, /Tomorrow: Tuesday 29 December 2026/);
  const london = describeNow({ timezone: "Europe/London", now });
  assert.match(london, /Now: Sunday 27 December 2026, 19:30/);
  assert.match(london, /After that: .*Saturday 2 January 2027/);
});

test("a clock change does not skip or repeat a day", () => {
  const text = describeNow({ timezone: "America/New_York", now: new Date("2026-11-01T04:30:00Z") });
  assert.match(text, /Now: Sunday 1 November 2026, 00:30/);
  assert.match(text, /Tomorrow: Monday 2 November 2026/);
});

test("a missing or broken time zone falls back to the default", () => {
  assert.match(describeNow({}), /Asia\/Kolkata/);
  assert.match(describeNow({ timezone: "Mars/Base" }), /Asia\/Kolkata/);
});

test("saving a time zone keeps other settings and reaches the AI prompt", async (t) => {
  const { id } = await prisma.organization.create({
    data: {
      name: "Zone Org",
      slug: `zone-${Math.random().toString(36).slice(2, 10)}`,
      settings: { channels: { whatsapp: { ai: false } } },
    },
  });
  t.after(() => prisma.organization.delete({ where: { id } }));

  await assert.rejects(updateOrganization({ organizationId: id, data: { timezone: "Mars/Base" } }), /time zone/);
  await updateOrganization({ organizationId: id, data: { timezone: "Asia/Dubai" } });
  const organization = await updateOrganization({ organizationId: id, data: { name: "Renamed" } });
  assert.equal(organization.name, "Renamed");
  assert.deepEqual(organization.settings, {
    channels: { whatsapp: { ai: false } },
    timezone: "Asia/Dubai",
  });

  const system = await buildSystemContent({
    agent: { organizationId: id, systemPrompt: "Hello" },
    organization,
    contact: null,
    conversation: null,
    history: [],
  });
  assert.match(system, /Now: .*\(Asia\/Dubai\)/);
});
