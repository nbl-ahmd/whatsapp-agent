"use client";

import Link from "next/link";
import { useState } from "react";
import { Check } from "lucide-react";
import { weSetUp } from "@/config/accountTypes";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

const STEPS = {
  connect: {
    title: "Connect a channel",
    body: "WhatsApp, Instagram, or a practice number to try things out.",
    href: "/whatsapp/connection",
    label: "Connect",
  },
  ai: {
    title: "Add your AI key",
    body: "Your agent uses it to write answers. A test tells you right away if it works.",
    href: "/settings/ai",
    label: "Add key",
  },
  knowledge: {
    title: "Tell it about your business",
    body: "Prices, opening hours, policies: whatever customers ask about.",
    href: "/knowledge",
    label: "Add knowledge",
  },
  replies: {
    title: "Switch on automatic replies",
    body: "AI answers, a welcome message, or fixed replies to certain words.",
    href: "/whatsapp",
    label: "Choose replies",
  },
  message: {
    title: "Receive your first message",
    body: "Write to your number, or play the customer with a practice number.",
    href: "/whatsapp/test",
    label: "Try it",
  },
};

const AI_WAITING = {
  title: "We switch on the AI for you",
  body: "You asked to use our AI. We check each request first. Carry on with the other steps.",
};

// When we do the Meta side, these two are ours.
const OURS = {
  connect: {
    title: "We connect your number",
    body: "There are a few things we need from you first.",
    href: "/setup",
    label: "See your part",
  },
  replies: {
    title: "We switch on automatic replies",
    body: "You can switch them off or on at any time.",
    href: "/whatsapp",
    label: "See replies",
  },
};

/** Setup checklist. The server decides what is done, from what really works. */
export function GetStarted() {
  const { isAdmin } = useAuth();
  const { data, reload } = useResource("/api/organizations/onboarding", { refreshMs: 15_000 });
  const [hidden, setHidden] = useState(false);
  if (!data || data.complete || data.dismissed || hidden) return null;

  const done = data.steps.filter((step) => step.done).length;
  const next = data.steps.find((step) => !step.done && !(step.id === "ai" && data.aiWaiting));

  async function dismiss() {
    setHidden(true);
    try {
      await api.patch("/api/organizations/onboarding", { dismissed: true });
    } catch {
      setHidden(false);
      reload();
    }
  }

  return (
    <div data-tour="get-started">
      <SectionCard
        title="Get started"
        description={`${done} of ${data.steps.length} done`}
        contentClassName="px-0"
        className="pb-0"
        action={
          <span className="flex gap-1">
            {data.accountType === "managed" ? null : (
              <Button variant="outline" size="sm" asChild>
                <Link href="/setup">Setup guide</Link>
              </Button>
            )}
            {isAdmin ? (
              <Button variant="ghost" size="sm" onClick={dismiss}>
                Hide this
              </Button>
            ) : null}
          </span>
        }
      >
        <div className="px-4 pb-2">
          <Progress aria-label="Setup progress" value={(done / data.steps.length) * 100} />
        </div>
        <ol className="divide-y">
          {data.steps.map((step) => {
            const waiting = step.id === "ai" && data.aiWaiting;
            const included = step.id === "ai" && data.accountType !== "byok";
            const copy = waiting ? AI_WAITING : included ? { ...STEPS.ai, title: "AI included", body: "The last test failed. Test it again.", label: "Test it" } : ((weSetUp(data) && OURS[step.id]) || STEPS[step.id]);
            const current = step === next;
            return (
              <li key={step.id} className="flex items-center gap-3 px-4 py-3">
                <span
                  className={`grid size-6 shrink-0 place-items-center rounded-full ${
                    step.done ? "bg-emerald-600 text-white" : current ? "ring-2 ring-primary" : "ring-1 ring-border"
                  }`}
                >
                  {step.done ? <Check className="size-3.5" aria-label="Done" /> : null}
                </span>
                <div className="min-w-0 flex-1">
                  <p className={`text-sm font-medium ${step.done ? "text-muted-foreground" : ""}`}>{copy.title}</p>
                  {step.done ? null : <p className="text-sm text-muted-foreground">{copy.body}</p>}
                </div>
                {step.done || waiting ? null : (
                  <Button size="sm" variant={current ? "default" : "outline"} asChild>
                    <Link href={copy.href}>{copy.label}</Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ol>
      </SectionCard>
    </div>
  );
}
