"use client";

import Link from "next/link";
import { Compass } from "lucide-react";
import { BEFORE_CUSTOMERS, FIXES, KEY_LIST } from "@/config/setupGuide";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { HowTo } from "@/components/setup/HowTo";
import { SetupStep } from "@/components/SetupStep";
import { AdminOnlyNote, ErrorAlert, LoadingRows, PageHeader, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";

/**
 * The whole setup for a business that brings its own keys, in order. Ticks come
 * from the server. It cannot see everything (a token that will expire, an app
 * that is not published), so a finished list still ends with checks to make.
 */

const NEEDS = [
  ["A Facebook account", "To create a free Meta app."],
  ["A phone number for WhatsApp", "Best is one that is not used in the WhatsApp app. Meta gives you a test number to start with."],
  ["A Google or OpenAI account", "For the AI that writes the answers."],
  ["A bank card", "For Meta and the AI provider, once you go live. They charge you directly."],
  ["Links to your privacy policy and data deletion page", "Meta asks for them when you publish your app."],
];

const startTour = () => window.dispatchEvent(new Event("start-tour"));

function GoTo({ href, children, variant }) {
  return (
    <Button size="sm" variant={variant} asChild>
      <Link href={href}>{children}</Link>
    </Button>
  );
}

function buildSteps({ settings, numbers, webhook, onboarding, instagram }) {
  const { meta } = settings;
  const done = Object.fromEntries(onboarding.steps.map((step) => [step.id, step.done]));
  return [
    {
      id: "practice",
      title: "Try it with a practice number",
      optional: true,
      done: numbers.some((number) => number.providerMode === "simulator"),
      body: "See how everything works before you touch Meta. You play the customer, and nothing is sent to WhatsApp.",
      action: ["/whatsapp/connection", "Add practice number"],
    },
    {
      id: "ai",
      title: "Add your AI key",
      done: done.ai,
      body: "The AI uses it to write answers. Google Gemini is the quickest to start with. Pick one, not both.",
      guides: ["geminiKey", "openaiKey"],
      action: ["/settings/ai", "Add AI key"],
    },
    {
      id: "keys",
      title: "Create your Meta app and copy its keys",
      done: meta.accessTokenConfigured && meta.appSecretConfigured,
      body: "This is the longest step. You need two things from Meta: the app secret and an access token.",
      guides: ["metaApp", "appSecret", "permanentToken", "temporaryToken"],
      action: ["/whatsapp/connection", "Paste the keys"],
    },
    {
      id: "number",
      title: "Connect your WhatsApp number",
      done: numbers.some((number) => number.providerMode !== "simulator"),
      body: "Start with Meta's test number, or go straight to your own.",
      guides: ["accountId", "realNumber"],
      action: ["/whatsapp/connection", "Choose the number"],
    },
    {
      id: "incoming",
      title: "Let messages arrive",
      done: Boolean(webhook?.lastLiveMessageAt),
      body: "Tell Meta where to send messages, then write to your number from another phone. This ticks itself when the first message arrives.",
      guides: ["webhook", "publish"],
      action: ["/whatsapp/connection", "Get the address and token"],
    },
    {
      id: "knowledge",
      title: "Teach the AI about your business",
      done: done.knowledge,
      body: "Write down your prices, opening hours and policies. The AI answers from this.",
      action: ["/knowledge", "Add knowledge"],
    },
    {
      id: "replies",
      title: "Switch on automatic replies",
      done: done.replies,
      body: "Nothing is answered automatically until you switch it on. You can switch it off at any time.",
      action: ["/whatsapp", "Choose replies"],
    },
    {
      id: "instagram",
      title: "Connect Instagram",
      optional: true,
      done: instagram.some((account) => account.status === "connected"),
      body: "Answers direct messages, and can write to people who comment. It uses its own keys from your Meta app.",
      guides: ["instagramAccount", "instagramApp", "instagramConfig", "publish"],
      action: ["/instagram/connection", "Connect Instagram"],
    },
  ];
}

export function SetupGuide() {
  const { isAdmin } = useAuth();
  const settings = useResource("/api/settings");
  const numbers = useResource("/api/whatsapp/numbers");
  const onboarding = useResource("/api/organizations/onboarding");
  const instagram = useResource("/api/instagram/accounts");
  const webhook = useResource("/api/whatsapp/webhook-status", { refreshMs: 10_000 });

  const error = settings.error ?? numbers.error ?? onboarding.error ?? instagram.error;
  const ready = settings.data && numbers.data && onboarding.data && instagram.data;
  const header = (
    <PageHeader
      title="Setup guide"
      description="Everything you need to go live with your own keys, in order. Stop at any point and carry on later."
      actions={
        <Button variant="outline" size="sm" onClick={startTour}>
          <Compass />
          Tour the app
        </Button>
      }
    />
  );

  if (error) return <>{header}<ErrorAlert error={error} /></>;
  if (!ready) return <>{header}<LoadingRows rows={5} /></>;

  if (settings.data.accountType === "managed") {
    return (
      <>
        <PageHeader title="Setup guide" />
        <SectionCard title="Your keys are taken care of" className="max-w-3xl">
          <p className="text-sm text-muted-foreground">
            This is a managed account, so we look after the Meta app and the AI. You only connect your number.
          </p>
          <div className="mt-4">
            <GoTo href="/whatsapp/connection">Connect WhatsApp</GoTo>
          </div>
        </SectionCard>
      </>
    );
  }

  const steps = buildSteps({
    settings: settings.data,
    numbers: numbers.data.phoneNumbers,
    webhook: webhook.data,
    onboarding: onboarding.data,
    instagram: instagram.data.accounts,
  });
  const required = steps.filter((step) => !step.optional);
  const finished = required.filter((step) => step.done).length;
  const next = required.find((step) => !step.done);
  const { ai, meta, instagram: igSettings } = settings.data;
  const saved = {
    ai: ai.apiKeyConfigured,
    token: meta.accessTokenConfigured,
    secret: meta.appSecretConfigured,
    verify: meta.verifyTokenConfigured,
    instagram: igSettings.configured,
  };

  return (
    <>
      {header}
      <div className="max-w-3xl space-y-5">
        <AdminOnlyNote isAdmin={isAdmin} />

        {finished === 0 ? (
          <SectionCard title="Have these ready">
            <ul className="space-y-2 text-sm">
              {NEEDS.map(([what, why]) => (
                <li key={what}>
                  <span className="font-medium">{what}</span>
                  <span className="block text-muted-foreground">{why}</span>
                </li>
              ))}
            </ul>
          </SectionCard>
        ) : null}

        <SectionCard
          title={next ? "Your steps" : "Setup steps done"}
          description={next ? `${finished} of ${required.length} done` : "Check the list below before real customers write to you."}
          contentClassName="px-0"
          className="pb-0"
        >
          <div className="px-4 pb-3">
            <Progress aria-label="Setup progress" value={(finished / required.length) * 100} />
          </div>
          <div>
            {steps.map((step, index) => (
              <SetupStep
                key={step.id}
                number={index + 1}
                title={step.title}
                optional={step.optional}
                done={step.done}
                open={step === next}
              >
                <p className="text-sm text-muted-foreground">{step.body}</p>
                {step.guides?.map((id) => (
                  <HowTo key={id} id={id} />
                ))}
                <GoTo href={step.action[0]} variant={step === next ? "default" : "outline"}>
                  {step.done ? "Open" : step.action[1]}
                </GoTo>
              </SetupStep>
            ))}
          </div>
        </SectionCard>

        {next ? null : (
          <SectionCard title="Before real customers write to you" description="We cannot check these for you.">
            <ul className="list-disc space-y-1.5 pl-5 text-sm">
              {BEFORE_CUSTOMERS.checks.map((check) => (
                <li key={check}>{check}</li>
              ))}
            </ul>
            <div className="mt-4 space-y-3">
              {BEFORE_CUSTOMERS.guides.map((id) => (
                <HowTo key={id} id={id} />
              ))}
            </div>
          </SectionCard>
        )}

        <SectionCard
          title="Your keys"
          description="They are stored encrypted. Once saved, a key is never shown again."
          contentClassName="px-0"
          className="pb-0"
        >
          <ul className="-mt-4 divide-y">
            {KEY_LIST.map((key) => (
              <li key={key.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
                <div className="min-w-48 flex-1">
                  <p className="text-sm font-medium">{key.name}</p>
                  <p className="text-xs text-muted-foreground">Lasts: {key.life.charAt(0).toLowerCase() + key.life.slice(1)}</p>
                </div>
                {saved[key.id] ? (
                  <StatusBadge tone="green">Saved</StatusBadge>
                ) : (
                  <StatusBadge>{key.optional ? "Optional" : "Not added"}</StatusBadge>
                )}
                <Button size="sm" variant="ghost" asChild>
                  <Link href={key.href} aria-label={`${saved[key.id] ? "Change" : "Add"} ${key.name}`}>
                    {saved[key.id] ? "Change" : "Add"}
                  </Link>
                </Button>
              </li>
            ))}
          </ul>
        </SectionCard>

        <SectionCard title="If something stops working" contentClassName="px-0" className="pb-0">
          <div className="-mt-4 divide-y">
            {FIXES.map((fix) => (
              <details key={fix.question} className="px-4 py-3">
                <summary className="cursor-pointer text-sm font-medium">{fix.question}</summary>
                <p className="mt-2 text-sm text-muted-foreground">{fix.answer}</p>
                {fix.href ? (
                  <Link href={fix.href} className="mt-2 inline-block text-sm font-medium text-primary hover:underline">
                    {fix.label}
                  </Link>
                ) : null}
              </details>
            ))}
          </div>
        </SectionCard>

        <p className="text-sm text-muted-foreground">
          Meta, Google and OpenAI sometimes rename their buttons. If a step does not match what you see, look for the
          closest name.
        </p>
      </div>
    </>
  );
}
