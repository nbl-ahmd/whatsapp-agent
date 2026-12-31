"use client";

import Link from "next/link";
import { useState } from "react";
import { ArrowRight, Bot, CircleAlert, MessageCircleReply, MessageSquareQuote, Mic, Phone, Zap } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { EmptyState, ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/** What each switch means, and what else has to be true for it to do anything. */
function featuresFor(channel, state, ai) {
  const place = channel === "instagram" ? "direct messages" : "WhatsApp messages";
  const features = [
    {
      key: "ai",
      icon: Bot,
      title: "AI replies",
      body: `Your AI agent answers ${place} using your knowledge base.`,
      problem: ai.waiting
        ? { text: "We still have to switch on the AI for you.", href: "/settings/ai", label: "See status" }
        : !ai.ready
        ? { text: "Add an AI key before it can answer.", href: "/settings/ai", label: "Add AI key" }
        : !ai.activeAgent
          ? { text: "No AI agent is active.", href: "/ai-agents", label: "Choose an agent" }
          : null,
      href: "/ai-agents",
      link: "Edit agent",
    },
    {
      key: "automations",
      icon: MessageCircleReply,
      title: channel === "instagram" ? "DM auto-replies" : "Auto-replies",
      body: "Fixed answers for certain words, and a welcome message. These go first; the AI answers the rest.",
      status: count(state.activeRules, "reply on", "replies on"),
      href: `/${channel}/replies`,
      link: "Manage replies",
    },
  ];
  if (channel === "whatsapp") {
    features.push({
      key: "voiceReplies",
      icon: Mic,
      title: "Voice replies",
      body: "Answer a voice message with a voice message. Typed messages, links and lists still get text. With your own AI key this may cost extra.",
      problem: ai.canSpeak || ai.waiting
        ? null
        : { text: "This needs a Google AI key. Until then, replies are text.", href: "/settings/ai", label: "AI provider" },
      href: "/ai-agents",
      link: "Edit agent",
    });
    // Shown only where the server can carry calls, so nobody flips a dead switch.
    if (state.callsReady) {
      features.push({
        key: "calls",
        icon: Phone,
        title: "Voice calls",
        body: "The AI answers when a customer calls this number on WhatsApp. Calling must also be switched on for the number at Meta. Each minute costs extra.",
        href: "/ai-agents",
        link: "Edit agent",
      });
    }
  }
  if (channel === "instagram") {
    features.push({
      key: "comments",
      icon: MessageSquareQuote,
      title: "Comment to DM",
      body: "When someone comments on a post, send them a private message.",
      status: count(state.activeCommentRules, "rule on", "rules on"),
      href: "/instagram/comments",
      link: "Manage rules",
    });
  }
  return features;
}

/** The first thing on a channel page: is it connected, and what is switched on. */
export function ChannelOverview({ channel, name, connectHint }) {
  const { isAdmin } = useAuth();
  const { data, error, reload } = useResource("/api/channels", { refreshMs: 20_000 });
  const [saving, setSaving] = useState(null);
  const [failed, setFailed] = useState(null);

  if (error) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={4} />;
  const state = data[channel];

  if (!state.connected) {
    return (
      <EmptyState
        icon={Zap}
        title={`Connect ${name} to get started`}
        description={connectHint}
        action={
          <Button asChild>
            <Link href={`/${channel}/connection`}>Connect {name}</Link>
          </Button>
        }
      />
    );
  }

  async function flip(key, on) {
    setSaving(key);
    setFailed(null);
    try {
      await api.patch(`/api/channels/${channel}`, { [key]: on });
      toast.success(on ? "Switched on" : "Switched off");
      reload();
    } catch (caught) {
      setFailed(caught);
    } finally {
      setSaving(null);
    }
  }

  return (
    <div className="space-y-5">
      <ErrorAlert error={failed} />

      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border bg-card px-4 py-3 text-sm">
        {state.accounts.map((account) => {
          const good = ["CONNECTED", "connected"].includes(account.status);
          return (
            <span key={account.label} className="flex items-center gap-2 font-medium">
              <span className={`size-2 rounded-full ${good ? "bg-emerald-500" : "bg-amber-500"}`} />
              {account.label}
              {account.simulator ? <StatusBadge tone="amber">Practice number</StatusBadge> : null}
              {good ? null : <StatusBadge tone="amber">Needs attention</StatusBadge>}
            </span>
          );
        })}
        <Link
          href="/inbox"
          className="ml-auto flex items-center gap-1 text-muted-foreground hover:text-foreground"
        >
          {state.waitingForPerson
            ? `${count(state.waitingForPerson, "chat", "chats")} with your team`
            : "Open inbox"}
          <ArrowRight className="size-3.5" />
        </Link>
      </div>

      <SectionCard title="What runs automatically" contentClassName="px-0" className="pb-0">
        <ul className="-mt-4 divide-y" data-tour="channel-switches">
          {featuresFor(channel, state, data.ai).map((feature) => {
            const on = state.switches[feature.key];
            const id = `switch-${channel}-${feature.key}`;
            return (
              <li key={feature.key} className="flex items-start gap-4 px-4 py-4">
                <feature.icon
                  className={`mt-0.5 size-5 shrink-0 ${on ? "text-primary" : "text-muted-foreground"}`}
                />
                <div className="min-w-0 flex-1">
                  <label htmlFor={id} className="text-sm font-medium">
                    {feature.title}
                  </label>
                  <p className="mt-0.5 max-w-prose text-sm text-muted-foreground">{feature.body}</p>
                  {on && feature.problem ? (
                    <p className="mt-2 flex flex-wrap items-center gap-1.5 text-sm text-amber-800 dark:text-amber-300">
                      <CircleAlert className="size-4" />
                      {feature.problem.text}
                      <Link href={feature.problem.href} className="font-medium underline underline-offset-2">
                        {feature.problem.label}
                      </Link>
                    </p>
                  ) : (
                    <p className="mt-2 flex flex-wrap items-center gap-x-3 text-sm">
                      {feature.status ? <span className="text-muted-foreground">{feature.status}</span> : null}
                      <Link href={feature.href} className="font-medium text-primary hover:underline">
                        {feature.link}
                      </Link>
                    </p>
                  )}
                </div>
                <Switch
                  id={id}
                  checked={on}
                  disabled={!isAdmin || saving === feature.key}
                  onCheckedChange={(next) => flip(feature.key, next)}
                />
              </li>
            );
          })}
        </ul>
      </SectionCard>

      <p className="text-sm text-muted-foreground">
        Medical questions always go to a person, whatever is switched on here.
        {isAdmin ? null : " Only owners and admins can change these switches."}
      </p>
    </div>
  );
}
