"use client";

import { useState } from "react";
import { BookOpen, Loader2, Plus, Trash2 } from "lucide-react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { plural } from "@/lib/format";
import { useAuth } from "@/components/AuthProvider";
import { AdminOnly, AdminOnlyNote, EmptyState, ErrorAlert, LoadingRows, PageHeader, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

/**
 * Knowledge base: short documents about the business. "Always send" documents
 * go into every reply (who we are, how to talk); the others are picked by what
 * the customer asked. The agent may only state business facts found here.
 */

const CHANNELS = [
  { value: "whatsapp", label: "WhatsApp" },
  { value: "instagram", label: "Instagram" },
];

const BLANK = {
  id: null,
  title: "",
  body: "",
  tags: "",
  channels: [],
  alwaysInclude: false,
  isActive: true,
};

/** An outline still holding a gap must never reach a customer. */
const BLANK_SPACE = /\[(Service or product|price|cash, card, UPI|time|closed, or time to time|street, area, city|what is nearby|number|name, service, day and time|how, and how early|your rule)\]/;

/** Outlines for what customers ask most. Nothing is saved until the owner fills one in. */
const OUTLINES = [
  { title: "Prices", tags: "price, cost, how much, rate", body: "Our prices:\n- [Service or product]: [price]\n- [Service or product]: [price]\n\nHow to pay: [cash, card, UPI]" },
  { title: "Opening hours", tags: "open, close, hours, time, today, tomorrow, holiday", body: "We are open:\n- Monday to Friday: [time] to [time]\n- Saturday: [time] to [time]\n- Sunday: [closed, or time to time]" },
  { title: "Location and contact", tags: "where, address, location, directions, phone", body: "Address: [street, area, city]\nLandmark: [what is nearby]\nPhone: [number]" },
  { title: "Booking and cancelling", tags: "book, appointment, cancel, change, refund", body: "To book, a customer needs to tell us: [name, service, day and time]\nTo cancel or change: [how, and how early]\nRefunds: [your rule]" },
];

function toDraft(doc) {
  return {
    id: doc.id,
    title: doc.title,
    body: doc.body,
    tags: (doc.tags ?? []).join(", "),
    channels: doc.channels ?? [],
    alwaysInclude: doc.alwaysInclude,
    isActive: doc.isActive,
  };
}

export default function KnowledgePage() {
  const { isAdmin } = useAuth();
  const list = useResource("/api/knowledge");
  const [draft, setDraft] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);

  const docs = list.data?.docs ?? [];
  const active = draft ?? BLANK;

  function open(doc) {
    setDraft(doc ? toDraft(doc) : BLANK);
    setError(null);
    setNotice(null);
  }

  function toggleChannel(channel) {
    setDraft({
      ...active,
      channels: active.channels.includes(channel)
        ? active.channels.filter((item) => item !== channel)
        : [...active.channels, channel],
    });
  }

  async function run(action, done) {
    setPending(true);
    setError(null);
    setNotice(null);
    try {
      await action();
      if (done) setNotice(done);
      list.reload();
    } catch (caught) {
      setError(caught?.message ?? "That did not work");
    } finally {
      setPending(false);
    }
  }

  function save(event) {
    event.preventDefault();
    const payload = {
      title: active.title,
      body: active.body,
      tags: active.tags
        .split(",")
        .map((tag) => tag.trim())
        .filter(Boolean),
      channels: active.channels,
      alwaysInclude: active.alwaysInclude,
      isActive: active.isActive,
    };
    return run(async () => {
      const result = active.id
        ? await api.patch(`/api/knowledge/${active.id}`, payload)
        : await api.post("/api/knowledge", payload);
      setDraft(toDraft(result.doc));
    }, "Saved. The agent uses it from the next reply.");
  }

  function remove() {
    if (!active.id || !window.confirm(`Delete "${active.title}"?`)) return undefined;
    return run(async () => {
      await api.del(`/api/knowledge/${active.id}`);
      setDraft(null);
    }, "Deleted.");
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Knowledge"
        description="What the AI knows about your business. If the answer is not here, it offers a person instead of guessing."
        actions={
          <Button onClick={() => open(null)} disabled={!isAdmin}>
            <Plus />
            New document
          </Button>
        }
      />

      <AdminOnlyNote isAdmin={isAdmin} />
      <ErrorAlert error={error || list.error} />
      {notice ? <p className="text-sm text-emerald-700 dark:text-emerald-400">{notice}</p> : null}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <SectionCard title="Documents" description={plural(docs.length, "document")}>
          {list.loading ? (
            <LoadingRows rows={4} />
          ) : docs.length === 0 ? (
            <EmptyState
              icon={BookOpen}
              title="Nothing here yet"
              description="Start with prices and opening hours. Customers ask about those most."
            />
          ) : (
            <ul className="divide-y [contain:inline-size]">
              {docs.map((doc) => (
                <li key={doc.id}>
                  <button
                    type="button"
                    onClick={() => open(doc)}
                    className={`flex w-full items-start justify-between gap-3 px-1 py-3 text-left text-sm hover:bg-muted/50 ${
                      active.id === doc.id ? "bg-muted/60" : ""
                    }`}
                  >
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{doc.title}</span>
                      <span className="block truncate text-xs text-muted-foreground">{doc.body}</span>
                    </span>
                    <span className="flex shrink-0 flex-col items-end gap-1">
                      {doc.alwaysInclude ? <StatusBadge tone="blue">Always sent</StatusBadge> : null}
                      {!doc.isActive ? <StatusBadge>Off</StatusBadge> : null}
                      {doc.channels?.length ? (
                        <StatusBadge>{doc.channels.join(", ")}</StatusBadge>
                      ) : null}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </SectionCard>

        <SectionCard title={active.id ? "Edit document" : "New document"}>
          <form onSubmit={save}>
            <AdminOnly isAdmin={isAdmin} className="space-y-4">
            {active.id ? null : (
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Start from</span>
                {OUTLINES.map((outline) => (
                  <Button
                    key={outline.title}
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      const written = active.body.trim() && !OUTLINES.some((item) => item.body === active.body);
                      if (written && !window.confirm("Replace what you have written?")) return;
                      setDraft({ ...BLANK, ...outline });
                    }}
                  >
                    {outline.title}
                  </Button>
                ))}
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="kb-title">Title</Label>
              <Input
                id="kb-title"
                value={active.title}
                onChange={(event) => setDraft({ ...active, title: event.target.value })}
                required
                maxLength={120}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-body">Content</Label>
              <Textarea
                id="kb-body"
                rows={12}
                value={active.body}
                onChange={(event) => setDraft({ ...active, body: event.target.value })}
                required
                maxLength={6000}
              />
              <p className="text-xs text-muted-foreground">
                {BLANK_SPACE.test(active.body)
                  ? "Replace everything in [square brackets] with your own details, then save."
                  : "Plain sentences. Keep it short; long documents crowd out the rest."}
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="kb-tags">Keywords</Label>
              <Input
                id="kb-tags"
                value={active.tags}
                onChange={(event) => setDraft({ ...active, tags: event.target.value })}
                placeholder="price, plans, cost"
              />
              <p className="text-xs text-muted-foreground">
                Words customers use. A document is sent when their message matches.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
              <span className="text-muted-foreground">Use on</span>
              {CHANNELS.map((channel) => (
                <label key={channel.value} className="flex items-center gap-2">
                  <Checkbox
                    checked={active.channels.includes(channel.value)}
                    onCheckedChange={() => toggleChannel(channel.value)}
                  />
                  {channel.label}
                </label>
              ))}
              <span className="text-xs text-muted-foreground">(none ticked = all channels)</span>
            </div>
            <div className="flex flex-wrap items-center gap-6 text-sm">
              <label className="flex items-center gap-2">
                <Switch
                  checked={active.alwaysInclude}
                  onCheckedChange={(value) => setDraft({ ...active, alwaysInclude: value })}
                />
                Send with every reply
              </label>
              <label className="flex items-center gap-2">
                <Switch
                  checked={active.isActive}
                  onCheckedChange={(value) => setDraft({ ...active, isActive: value })}
                />
                Active
              </label>
            </div>
            <div className="flex gap-2">
              <Button type="submit" disabled={pending || BLANK_SPACE.test(active.body)}>
                {pending ? <Loader2 className="animate-spin" /> : null}
                Save
              </Button>
              {active.id ? (
                <Button type="button" variant="outline" onClick={remove} disabled={pending}>
                  <Trash2 />
                  Delete
                </Button>
              ) : null}
            </div>
            </AdminOnly>
          </form>
        </SectionCard>
      </div>
    </div>
  );
}
