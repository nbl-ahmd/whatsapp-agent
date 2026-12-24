"use client";

import Link from "next/link";
import { useState } from "react";
import { CircleAlert, Loader2, MessageCircleReply, Pencil, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { describeRule, isSimpleRule, rulesFor, wordsOf } from "@/lib/rules";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { EmptyState, ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

const PLACES = { whatsapp: "WhatsApp", instagram: "Instagram" };

function draftFrom(rule) {
  if (!rule) return { name: "", when: "words", words: "", text: "" };
  const words = wordsOf(rule);
  return {
    name: rule.name,
    when: rule.trigger === "CONVERSATION_STARTED" ? "first" : words ? "words" : "every",
    words,
    text: rule.actions[0].text ?? "",
  };
}

function RuleDialog({ rule, channel, comments, onClose, onSaved }) {
  const [draft, setDraft] = useState(() => draftFrom(rule));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const set = (key) => (value) => setDraft((current) => ({ ...current, [key]: value }));

  async function save(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const words = draft.words.trim();
    const fallback =
      draft.when === "first" ? "Welcome message" : draft.when === "every" ? "Reply to everyone" : words;
    const body = {
      name:
        draft.name.trim() ||
        `${PLACES[channel]}${comments ? " comment" : ""}: ${fallback}`.slice(0, 120),
      trigger: comments
        ? "COMMENT_RECEIVED"
        : draft.when === "first"
          ? "CONVERSATION_STARTED"
          : "MESSAGE_RECEIVED",
      conditions: draft.when === "words" ? [{ type: "contains_any", value: words }] : [],
      actions: [{ type: "send_message", text: draft.text.trim() }],
    };
    try {
      if (rule) await api.patch(`/api/automations/${rule.id}`, body);
      else await api.post("/api/automations", { ...body, channel, isActive: true });
      toast.success(rule ? "Changes saved" : "Reply added and switched on");
      onSaved();
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent>
        <form onSubmit={save} className="space-y-4">
          <DialogHeader>
            <DialogTitle>
              {rule ? "Edit" : "New"} {comments ? "comment rule" : "auto-reply"}
            </DialogTitle>
            <DialogDescription>
              {comments
                ? "They get one private message per comment. Instagram allows no more."
                : "This is sent instead of an AI answer to that message."}
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-1.5">
            <Label htmlFor="rule-when">When</Label>
            <Select value={draft.when} onValueChange={set("when")}>
              <SelectTrigger id="rule-when" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="words">
                  {comments ? "A comment has certain words" : "A message has certain words"}
                </SelectItem>
                {comments ? null : (
                  <SelectItem value="first">Someone writes for the first time</SelectItem>
                )}
                <SelectItem value="every">{comments ? "Anyone comments" : "Any message arrives"}</SelectItem>
              </SelectContent>
            </Select>
            {!comments && draft.when === "every" ? (
              <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
                <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                This answers every message, so the AI will not get to reply.
              </p>
            ) : null}
          </div>

          {draft.when === "words" ? (
            <div className="space-y-1.5">
              <Label htmlFor="rule-words">Words</Label>
              <Input
                id="rule-words"
                required
                value={draft.words}
                onChange={(event) => set("words")(event.target.value)}
                placeholder="price, cost, how much"
              />
              <p className="text-xs text-muted-foreground">
                Separate with commas. Any one of them is enough. Capital letters do not matter.
              </p>
            </div>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="rule-text">{comments ? "Private message to send" : "Reply with"}</Label>
            <Textarea
              id="rule-text"
              required
              rows={4}
              maxLength={channel === "instagram" ? 1000 : 4000}
              value={draft.text}
              onChange={(event) => set("text")(event.target.value)}
              placeholder={
                comments
                  ? "Hi! Thanks for your comment. Here are the details…"
                  : "Hi {{contact.name}}, thanks for writing to {{organization}}."
              }
            />
            {comments ? null : (
              <p className="text-xs text-muted-foreground">
                <code>{"{{contact.name}}"}</code> becomes the customer&apos;s name.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="rule-name">Name (optional, only your team sees it)</Label>
            <Input
              id="rule-name"
              maxLength={120}
              value={draft.name}
              onChange={(event) => set("name")(event.target.value)}
            />
          </div>

          <ErrorAlert error={error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : null}
              {rule ? "Save changes" : "Add and switch on"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The auto-replies (or comment rules) of one channel, each with its own switch. */
export function ReplyRules({ channel, comments = false }) {
  const { isAdmin } = useAuth();
  const automations = useResource("/api/automations");
  const channels = useResource("/api/channels");
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  const rules = rulesFor(automations.data?.automations, channel, comments);
  const switches = channels.data?.[channel]?.switches;
  const off = switches && !(comments ? switches.comments : switches.automations);

  async function run(id, task) {
    setBusy(id);
    setError(null);
    try {
      await task();
      automations.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const add = isAdmin ? (
    <Button size="sm" onClick={() => setEditing({ rule: null })}>
      <Plus />
      {comments ? "New rule" : "New reply"}
    </Button>
  ) : null;

  return (
    <div className="space-y-4">
      <ErrorAlert error={error ?? automations.error} />
      {off ? (
        <p className="flex flex-wrap items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:border-amber-500/20 dark:bg-amber-500/10 dark:text-amber-300">
          <CircleAlert className="size-4" />
          {comments ? "Comment to DM is" : "Auto-replies are"} switched off for {PLACES[channel]}, so nothing
          below runs.
          <Link href={`/${channel}`} className="font-medium underline underline-offset-2">
            Go to the switch
          </Link>
        </p>
      ) : null}

      <SectionCard
        title={comments ? "Comment to DM" : "Auto-replies"}
        description={
          comments
            ? "Someone comments, they get a private message, and the chat continues in your inbox."
            : "Fixed answers that are always worded your way. The AI handles everything else."
        }
        action={add}
        contentClassName="px-0"
      >
        {automations.loading ? (
          <LoadingRows rows={3} className="px-4" />
        ) : rules.length === 0 ? (
          <EmptyState
            icon={MessageCircleReply}
            className="mx-4"
            title={comments ? "No comment rules yet" : "No auto-replies yet"}
            description={
              comments
                ? "For example: when a comment has “price”, send your price list by DM."
                : "For example: when a message has “price”, send your price list."
            }
            action={add}
          />
        ) : (
          <ul className="divide-y">
            {rules.map((rule) => (
              <li key={rule.id} className="flex items-start gap-3 px-4 py-3">
                <Switch
                  className="mt-0.5"
                  aria-label={`${rule.name}: on or off`}
                  checked={rule.isActive}
                  disabled={!isAdmin || busy === rule.id}
                  onCheckedChange={(isActive) =>
                    run(rule.id, () => api.post(`/api/automations/${rule.id}/toggle`, { isActive }))
                  }
                />
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                    {rule.name}
                    {comments || rule.channel ? null : <StatusBadge>All channels</StatusBadge>}
                  </p>
                  <p className="text-sm text-muted-foreground">{describeRule(rule)}</p>
                  {isSimpleRule(rule) ? (
                    <p className="mt-1 line-clamp-2 text-sm">“{rule.actions[0].text}”</p>
                  ) : null}
                </div>
                {!isAdmin ? null : isSimpleRule(rule) ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Edit ${rule.name}`}
                    onClick={() => setEditing({ rule })}
                  >
                    <Pencil />
                  </Button>
                ) : (
                  <Button variant="ghost" size="icon-sm" asChild>
                    <Link href="/automations" aria-label={`Edit ${rule.name} in Advanced rules`}>
                      <Pencil />
                    </Link>
                  </Button>
                )}
                {isAdmin ? (
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete ${rule.name}`}
                    disabled={busy === rule.id}
                    onClick={() => {
                      const everywhere = comments || rule.channel ? "" : " It runs on all channels.";
                      if (!window.confirm(`Delete “${rule.name}”?${everywhere} This cannot be undone.`)) return;
                      run(rule.id, () => api.del(`/api/automations/${rule.id}`));
                    }}
                  >
                    <Trash2 />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </SectionCard>

      <p className="text-sm text-muted-foreground">
        Need tags, forms or several steps?{" "}
        <Link href="/automations" className="font-medium text-primary hover:underline">
          Use the advanced editor
        </Link>
      </p>

      {editing ? (
        <RuleDialog
          rule={editing.rule}
          channel={channel}
          comments={comments}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            automations.reload();
          }}
        />
      ) : null}
    </div>
  );
}
