"use client";

import Link from "next/link";
import { useState } from "react";
import { Check } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { InstallApp, NotificationSwitch } from "@/components/DeviceAlerts";
import { Switch } from "@/components/ui/switch";
import { ACCOUNT_TYPE_NAMES } from "@/config/accountTypes";

function TimeZone({ saved, isAdmin, reload }) {
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const value = draft ?? saved;

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.patch("/api/organizations", { timezone: value });
      toast.success("Time zone saved");
      reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="Time zone">
      <form className="space-y-3" onSubmit={save}>
        <ErrorAlert error={error} />
        <Label htmlFor="org-timezone" className="sr-only">
          Time zone
        </Label>
        <div className="flex gap-2">
          <Input
            id="org-timezone"
            list="timezones"
            value={value}
            onChange={(event) => setDraft(event.target.value)}
            disabled={!isAdmin}
            required
          />
          <datalist id="timezones">
            {Intl.supportedValuesOf("timeZone").map((zone) => (
              <option key={zone} value={zone} />
            ))}
          </datalist>
          {isAdmin ? (
            <Button type="submit" disabled={busy || value === saved}>
              Save
            </Button>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          Your AI uses this to know what &ldquo;today&rdquo; and &ldquo;tomorrow&rdquo; mean.
        </p>
      </form>
    </SectionCard>
  );
}

function WaitingEmails({ on, available, isAdmin, reload }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function flip(next) {
    setBusy(true);
    setError(null);
    try {
      await api.patch("/api/organizations", { waitingEmails: next });
      toast.success(next ? "Switched on" : "Switched off");
      reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard title="Email alerts" contentClassName="space-y-3">
      <ErrorAlert error={error} />
      <div className="flex items-center justify-between gap-4">
        <div>
          <Label htmlFor="waiting-emails">Email us when a customer is waiting</Label>
          <p id="waiting-emails-hint" className="mt-1 text-sm text-muted-foreground">
            If the AI passes a chat to your team and nobody replies within 5 minutes, everyone on your team gets one
            email. It has the customer&apos;s name, the reason and a link to the chat, not their messages.
          </p>
        </div>
        <Switch
          id="waiting-emails"
          aria-describedby="waiting-emails-hint"
          checked={on}
          disabled={!isAdmin || busy}
          onCheckedChange={flip}
        />
      </div>
      {available ? null : (
        <p className="text-sm text-amber-700 dark:text-amber-300">
          Email is not set up on this server yet, so no emails are sent for now.
        </p>
      )}
    </SectionCard>
  );
}

function AccountType({ onboarding, isAdmin, reload }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function ask(path, message) {
    setBusy(true);
    setError(null);
    try {
      await api.post(path, {});
      toast.success(message);
      reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  const options = [
    {
      type: "byok",
      name: ACCOUNT_TYPE_NAMES.byok,
      body: "You connect your own Meta and AI accounts, and pay each of them directly.",
    },
    {
      type: "ai_included",
      name: ACCOUNT_TYPE_NAMES.ai_included,
      body: "You connect your own Meta account and pay Meta directly. The AI comes with your account.",
      note: "Needs our approval",
      requestedAt: onboarding.aiRequestedAt,
      requested: "Asked for on",
      action: "Ask for this",
      ask: () => ask("/api/organizations/ai-request", "Request sent"),
    },
    {
      type: "managed",
      name: ACCOUNT_TYPE_NAMES.managed,
      body: "We do the setup and include the AI. You connect your number and start. Meta still charges you for messages.",
      note: "Opening later",
      requestedAt: onboarding.managedRequestedAt,
      requested: "On the list since",
      action: "Join the waiting list",
      ask: () => ask("/api/organizations/managed-request", "You are on the list"),
    },
  ];

  return (
    <SectionCard title="Account type" contentClassName="space-y-3">
      <ErrorAlert error={error} />
      <div className="grid gap-3 md:grid-cols-3">
        {options.map((option, index) => {
          const current = option.type === onboarding.accountType;
          // Only offer what adds to what the account already has.
          const offered = option.ask && index > options.findIndex(({ type }) => type === onboarding.accountType);
          return (
            <div
              key={option.type}
              className={`flex flex-col gap-2 rounded-lg border p-4 ${current ? "border-primary" : ""}`}
            >
              <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                {option.name}
                {current ? (
                  <StatusBadge tone="indigo">
                    <Check className="size-3" />
                    Current
                  </StatusBadge>
                ) : offered ? (
                  <StatusBadge>{option.note}</StatusBadge>
                ) : null}
              </p>
              <p className="text-sm text-muted-foreground">{option.body}</p>
              {current && option.type !== "managed" ? (
                <Button size="sm" variant="outline" className="mt-auto w-fit" asChild>
                  <Link href="/setup">Open the setup guide</Link>
                </Button>
              ) : null}
              {offered && option.requestedAt ? (
                <p className="mt-auto text-sm text-emerald-700 dark:text-emerald-300">
                  {option.requested} {formatDateTime(option.requestedAt)}
                </p>
              ) : null}
              {offered && !option.requestedAt ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-auto w-fit"
                  disabled={!isAdmin || busy}
                  onClick={option.ask}
                >
                  {option.action}
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>
    </SectionCard>
  );
}

export default function BusinessSettingsPage() {
  const { isAdmin } = useAuth();
  const organization = useResource("/api/organizations");
  const onboarding = useResource("/api/organizations/onboarding");
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  if (organization.error || onboarding.error) {
    return <ErrorAlert error={organization.error ?? onboarding.error} />;
  }
  if (!organization.data || !onboarding.data) return <LoadingRows rows={4} />;
  const name = draft ?? organization.data.organization.name;

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.patch("/api/organizations", { name });
      toast.success("Name saved");
      organization.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SectionCard title="Business name">
        <form className="space-y-3" onSubmit={save}>
          <ErrorAlert error={error} />
          <Label htmlFor="org-name" className="sr-only">
            Business name
          </Label>
          <div className="flex gap-2">
            <Input id="org-name" value={name} onChange={(event) => setDraft(event.target.value)} disabled={!isAdmin} required />
            {isAdmin ? (
              <Button type="submit" disabled={busy || name === organization.data.organization.name}>
                Save
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-muted-foreground">Your AI and messages use this name with customers.</p>
        </form>
      </SectionCard>
      <TimeZone
        saved={organization.data.organization.settings?.timezone ?? "Asia/Kolkata"}
        isAdmin={isAdmin}
        reload={organization.reload}
      />
      <SectionCard title="This device" contentClassName="space-y-5">
        <NotificationSwitch />
        <InstallApp />
      </SectionCard>
      <WaitingEmails
        on={organization.data.organization.settings?.waitingEmails === true}
        available={organization.data.emailEnabled}
        isAdmin={isAdmin}
        reload={organization.reload}
      />
      <AccountType onboarding={onboarding.data} isAdmin={isAdmin} reload={onboarding.reload} />
      <p className="text-sm text-muted-foreground">
        Looking for connections? They are on the{" "}
        <Link href="/whatsapp/connection" className="font-medium text-primary hover:underline">
          WhatsApp
        </Link>{" "}
        and{" "}
        <Link href="/instagram/connection" className="font-medium text-primary hover:underline">
          Instagram
        </Link>{" "}
        pages.
      </p>
    </>
  );
}
