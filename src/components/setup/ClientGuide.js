import Link from "next/link";
import { Check } from "lucide-react";
import { CLIENT_NEEDS } from "@/config/setupGuide";
import { HowTo } from "@/components/setup/HowTo";
import { FullStepsToggle } from "@/components/setup/WeDoThis";
import { SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";

function Task({ title, children }) {
  return (
    <li className="space-y-2 px-4 py-3">
      <p className="text-sm font-medium">{title}</p>
      {children}
    </li>
  );
}

const Text = ({ children }) => <p className="text-sm text-muted-foreground">{children}</p>;

/**
 * Setup for a business whose Meta side we do. Their own tasks happen in Meta or
 * on a call, where we cannot see them, so those have no ticks. Ours do.
 */
export function ClientGuide({ steps, onShowSteps }) {
  const done = Object.fromEntries(steps.map((step) => [step.id, Boolean(step.done)]));
  const connected = done.number;
  const ours = [
    { title: "Set up Meta", done: done.keys },
    { title: "Connect your number", done: done.number },
    { title: "Check that messages arrive", done: done.incoming },
    { title: "Switch on the AI", done: done.ai },
    { title: "Teach the AI about your business", done: done.knowledge },
    { title: "Switch on automatic replies", done: done.replies },
  ];
  const finished = ours.filter((step) => step.done).length;
  const ready = finished === ours.length;

  return (
    <>
      {connected ? null : (
        <>
          <SectionCard title="Have these ready">
            <ul className="space-y-2 text-sm">
              {CLIENT_NEEDS.map(([what, why]) => (
                <li key={what}>
                  <span className="font-medium">{what}</span>
                  <span className="block text-muted-foreground">{why}</span>
                </li>
              ))}
            </ul>
          </SectionCard>

          <SectionCard
            title="Before our call"
            description="You do not need a developer account, and there are no keys to copy."
            contentClassName="px-0"
            className="pb-0"
          >
            <ol className="-mt-4 divide-y">
              <Task title="1. Open your free Meta business account">
                <HowTo id="clientPortfolio" />
              </Task>
              <Task title="2. Invite us">
                <HowTo id="clientInvite" />
              </Task>
              <Task title="3. Send us your business facts">
                <Text>Your prices, opening hours, address and rules, and what customers ask most.</Text>
              </Task>
            </ol>
          </SectionCard>

          <SectionCard title="Together, on our call" contentClassName="px-0" className="pb-0">
            <ol className="-mt-4 divide-y">
              <Task title="4. Let us into this account">
                <Text>
                  Add us under Team with the name and email we give you, the role Admin and a temporary password. Your
                  own password stays private.
                </Text>
                <Button size="sm" variant="outline" asChild>
                  <Link href="/settings/team">Open Team</Link>
                </Button>
              </Task>
              <Task title="5. Add your phone number and card">
                <Text>
                  We set up Meta while you watch. Your phone gets a code, and you type it in. Then you add your bank
                  card in Meta, which charges you directly for messages.
                </Text>
              </Task>
            </ol>
          </SectionCard>
        </>
      )}

      <SectionCard
        title="We do this for you"
        description={ready ? "All done." : `${finished} of ${ours.length} done`}
        contentClassName="px-0"
        className="pb-0"
      >
        <ul className="-mt-4 divide-y">
          {ours.map((step) => (
            <li key={step.title} className="flex items-center gap-3 px-4 py-3">
              <span className="flex-1 text-sm font-medium">{step.title}</span>
              {step.done ? (
                <StatusBadge tone="green">
                  <Check className="size-3" />
                  Done
                </StatusBadge>
              ) : (
                <StatusBadge>Not yet</StatusBadge>
              )}
            </li>
          ))}
        </ul>
      </SectionCard>

      <SectionCard
        title={ready ? "Now try it" : "When we are done, try it"}
        contentClassName="px-0"
        className="pb-0"
      >
        <ul className="-mt-4 divide-y">
          {[
            ["Check what the AI knows", "Read what we added. If a price or an opening time is wrong, correct it.", "/knowledge", "Open Knowledge"],
            ["Write to your number like a customer", "Ask a price, then ask for a person. Press Take over in the inbox to answer yourself.", "/inbox", "Open Inbox"],
            ["You are in control", "Switch AI replies off or on at any time.", "/whatsapp", "Open WhatsApp"],
          ].map(([title, body, href, label]) => (
            <li key={href} className="flex flex-wrap items-center gap-3 px-4 py-3">
              <div className="min-w-48 flex-1">
                <p className="text-sm font-medium">{title}</p>
                <Text>{body}</Text>
              </div>
              <Button size="sm" variant={ready ? "default" : "outline"} asChild>
                <Link href={href}>{label}</Link>
              </Button>
            </li>
          ))}
        </ul>
      </SectionCard>

      <FullStepsToggle open={false} onToggle={onShowSteps} />
    </>
  );
}
