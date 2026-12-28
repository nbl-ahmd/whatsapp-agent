"use client";

import Link from "next/link";
import { useState } from "react";
import { Check, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { formatDateTime, titleCase } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";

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

function AccountType({ onboarding, isAdmin, reload }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const managed = onboarding.accountType === "managed";
  const requested = onboarding.managedRequestedAt;

  async function join() {
    setBusy(true);
    setError(null);
    try {
      await api.post("/api/organizations/managed-request", {});
      toast.success("You are on the list");
      reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  const options = [
    {
      name: "Your own keys",
      current: !managed,
      body: "You bring your Meta app and AI key. You pay Meta and your AI provider directly.",
    },
    {
      name: "Managed",
      current: managed,
      body: "We handle the Meta app and the AI for you. You connect your number and start. Meta still charges you for messages.",
    },
  ];

  return (
    <SectionCard title="Account type" contentClassName="space-y-3">
      <ErrorAlert error={error} />
      <div className="grid gap-3 sm:grid-cols-2">
        {options.map((option) => (
          <div
            key={option.name}
            className={`flex flex-col gap-2 rounded-lg border p-4 ${option.current ? "border-primary" : ""}`}
          >
            <p className="flex items-center gap-2 text-sm font-medium">
              {option.name}
              {option.current ? (
                <StatusBadge tone="indigo">
                  <Check className="size-3" />
                  Current
                </StatusBadge>
              ) : option.name === "Managed" ? (
                <StatusBadge>Opening later</StatusBadge>
              ) : null}
            </p>
            <p className="text-sm text-muted-foreground">{option.body}</p>
            {option.name === "Your own keys" && !managed ? (
              <Button size="sm" variant="outline" className="mt-auto w-fit" asChild>
                <Link href="/setup">Open the setup guide</Link>
              </Button>
            ) : null}
            {option.name === "Managed" && !managed ? (
              requested ? (
                <p className="mt-auto text-sm text-emerald-700 dark:text-emerald-300">
                  On the list since {formatDateTime(requested)}
                </p>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-auto w-fit"
                  disabled={!isAdmin || busy}
                  onClick={join}
                >
                  {busy ? <Loader2 className="animate-spin" /> : null}
                  Join the waiting list
                </Button>
              )
            ) : null}
          </div>
        ))}
      </div>
    </SectionCard>
  );
}

function Usage({ usage }) {
  return (
    <SectionCard title="Plan and usage" description={`${titleCase(usage?.plan ?? "trial")} plan`}>
      <dl className="space-y-4 text-sm">
        {(usage?.items ?? []).map((item) => {
          const full = item.limit !== null && item.used >= item.limit;
          return (
            <div key={item.key} className="space-y-1.5">
              <div className="flex justify-between gap-4">
                <dt className="first-letter:uppercase">{item.label}</dt>
                <dd className={`tabular-nums ${full ? "font-medium text-rose-700 dark:text-rose-300" : "text-muted-foreground"}`}>
                  {item.used.toLocaleString()}
                  {item.limit === null ? "" : ` of ${item.limit.toLocaleString()}`}
                </dd>
              </div>
              {item.limit === null ? null : (
                <Progress
                  aria-label={item.label}
                  value={Math.min(100, (item.used / Math.max(1, item.limit)) * 100)}
                />
              )}
            </div>
          );
        })}
      </dl>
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
      <AccountType onboarding={onboarding.data} isAdmin={isAdmin} reload={onboarding.reload} />
      <Usage usage={organization.data.usage} />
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
