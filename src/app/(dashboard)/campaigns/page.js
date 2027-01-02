"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { formatDateTime, plural, titleCase } from "@/lib/format";
import { useAuth } from "@/components/AuthProvider";
import { AdminOnly, AdminOnlyNote, EmptyState, ErrorAlert, PageHeader, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * Campaigns: one approved template to every opted-in contact, optionally
 * narrowed by tag. Sending takes a second click that names the audience size.
 */

const TONE = { draft: "zinc", scheduled: "indigo", sending: "amber", sent: "green", cancelled: "red" };

// Templates that need values or media would fail for every recipient.
const sendable = (template) => {
  const parts = JSON.stringify(template.components ?? []);
  return !/\{\{|"(IMAGE|VIDEO|DOCUMENT|LOCATION|CAROUSEL)"/i.test(parts);
};

const BLANK = { name: "", phoneNumberId: "", template: "", tag: "" };

export default function CampaignsPage() {
  const { isAdmin } = useAuth();
  const list = useResource("/api/campaigns", { refreshMs: 10_000 });
  const numbers = useResource("/api/whatsapp/numbers");
  const [draft, setDraft] = useState(BLANK);
  const templates = useResource(
    draft.phoneNumberId
      ? `/api/whatsapp/templates?phoneNumberId=${encodeURIComponent(draft.phoneNumberId)}`
      : null,
  );
  const [confirming, setConfirming] = useState(null);
  const [times, setTimes] = useState({});
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);

  const campaigns = list.data?.campaigns ?? [];
  const left = list.data?.messagesLeft ?? null;
  const tooMany = (campaign) => left !== null && campaign.audience > left;
  const approved = (templates.data?.templates ?? []).filter(sendable);

  async function run(action) {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught?.message ?? "That did not work");
    } finally {
      setPending(false);
      setConfirming(null);
      list.reload();
    }
  }

  const create = (event) => {
    event.preventDefault();
    const [templateName, language] = draft.template.split("|");
    run(async () => {
      await api.post("/api/campaigns", { ...draft, templateName, language });
      setDraft(BLANK);
    });
  };

  return (
    <div className="space-y-5">
      <PageHeader
        title="Campaigns"
        description="Send an approved template to contacts who have opted in."
        actions={
          <Button variant="outline" onClick={list.reload}>
            Refresh
          </Button>
        }
      />
      <AdminOnlyNote isAdmin={isAdmin} />
      <ErrorAlert error={error || list.error || templates.error} />

      <AdminOnly isAdmin={isAdmin} className="space-y-5">
      <SectionCard title="New campaign">
        <form className="grid gap-3 sm:grid-cols-2" onSubmit={create}>
          <div className="space-y-1.5">
            <Label htmlFor="campaign-name">Name</Label>
            <Input
              id="campaign-name"
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="campaign-tag">Only this tag (optional)</Label>
            <Input
              id="campaign-tag"
              value={draft.tag}
              onChange={(event) => setDraft({ ...draft, tag: event.target.value })}
            />
          </div>
          <div className="space-y-1.5">
            <Label>From number</Label>
            <Select
              value={draft.phoneNumberId}
              onValueChange={(phoneNumberId) =>
                setDraft({ ...draft, phoneNumberId, template: "" })
              }
            >
              <SelectTrigger className="w-full" aria-label="From number">
                <SelectValue placeholder="Choose a number" />
              </SelectTrigger>
              <SelectContent>
                {(numbers.data?.phoneNumbers ?? []).map((number) => (
                  <SelectItem key={number.id} value={number.phoneNumberId}>
                    {number.displayPhoneNumber}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Template</Label>
            <Select
              value={draft.template}
              onValueChange={(template) => setDraft({ ...draft, template })}
              disabled={!draft.phoneNumberId}
            >
              <SelectTrigger className="w-full" aria-label="Template">
                <SelectValue placeholder="Choose a template" />
              </SelectTrigger>
              <SelectContent>
                {approved.map((template) => (
                  <SelectItem
                    key={`${template.name}|${template.language}`}
                    value={`${template.name}|${template.language}`}
                  >
                    {template.name} ({template.language})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="sm:col-span-2">
            <Button
              type="submit"
              disabled={pending || !draft.name.trim() || !draft.phoneNumberId || !draft.template}
            >
              Save draft
            </Button>
          </div>
        </form>
      </SectionCard>

      <SectionCard title="Campaigns">
        {campaigns.length === 0 ? (
          <EmptyState title="No campaigns yet" description="Save a draft above. Nothing is sent until you confirm." />
        ) : (
          <ul className="divide-y text-sm">
            {campaigns.map((campaign) => (
              <li key={campaign.id} className="flex flex-wrap items-center gap-3 py-3">
                <div className="min-w-0 flex-1">
                  <p className="font-medium">{campaign.name}</p>
                  <p className="text-muted-foreground">
                    {campaign.templateName}
                    {campaign.tag ? ` · tag ${campaign.tag}` : ""}
                    {campaign.status === "scheduled"
                      ? ` · ${formatDateTime(campaign.scheduledAt)}`
                      : ""}
                    {campaign.status === "draft"
                      ? ` · ${plural(campaign.audience, "person", "people")} opted in`
                      : Object.entries(campaign.counts).map(([key, n]) => ` · ${n} ${key}`)}
                  </p>
                  {campaign.status === "draft" && tooMany(campaign) ? (
                    <p className="text-amber-800 dark:text-amber-300">
                      Your plan has {plural(left, "message", "messages")} left this month. Choose a smaller group, or upgrade.
                    </p>
                  ) : null}
                </div>
                <StatusBadge tone={TONE[campaign.status]}>{titleCase(campaign.status)}</StatusBadge>
                {campaign.status === "draft" ? (
                  <Button
                    size="sm"
                    disabled={pending || !campaign.audience || tooMany(campaign)}
                    onClick={() =>
                      confirming === campaign.id
                        ? run(() =>
                            api.post(`/api/campaigns/${campaign.id}/send`, {
                              expected: campaign.audience,
                            }),
                          )
                        : setConfirming(campaign.id)
                    }
                  >
                    {confirming === campaign.id ? `Confirm: send to ${plural(campaign.audience, "person", "people")}` : "Send"}
                  </Button>
                ) : null}
                {campaign.status === "draft" ? (
                  <>
                    <Input
                      type="datetime-local"
                      aria-label={`Send ${campaign.name} at`}
                      className="w-52"
                      value={times[campaign.id] ?? ""}
                      onChange={(event) =>
                        setTimes({ ...times, [campaign.id]: event.target.value })
                      }
                    />
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={pending || !campaign.audience || tooMany(campaign) || !times[campaign.id]}
                      onClick={() =>
                        run(() =>
                          api.post(`/api/campaigns/${campaign.id}/schedule`, {
                            sendAt: new Date(times[campaign.id]).toISOString(),
                            expected: campaign.audience,
                          }),
                        )
                      }
                    >
                      Schedule
                    </Button>
                  </>
                ) : null}
                {["draft", "scheduled", "sending"].includes(campaign.status) ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() =>
                      window.confirm(`Cancel ${campaign.name}? Messages already sent stay sent.`) &&
                      run(() => api.post(`/api/campaigns/${campaign.id}/cancel`, {}))
                    }
                  >
                    Cancel
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>
      </AdminOnly>
    </div>
  );
}
