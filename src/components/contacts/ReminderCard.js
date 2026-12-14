"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { formatDay, formatTime } from "@/lib/format";
import { SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";

const BLANK = { phoneNumberId: "", type: "text", text: "", templateName: "", when: "" };

/** Schedule one message to this contact. */
export function ReminderCard({ contactId }) {
  const path = `/api/contacts/${contactId}/reminders`;
  const list = useResource(path, { refreshMs: 30_000 });
  const numbers = useResource("/api/whatsapp/numbers");
  const [draft, setDraft] = useState(BLANK);
  const [error, setError] = useState(null);
  const set = (patch) => setDraft((current) => ({ ...current, ...patch }));
  const ready =
    draft.phoneNumberId && draft.when && (draft.type === "text" ? draft.text : draft.templateName).trim();

  async function run(action) {
    setError(null);
    try {
      await action();
      list.reload();
    } catch (caught) {
      setError(caught?.message ?? "That did not work");
    }
  }

  const schedule = (event) => {
    event.preventDefault();
    run(async () => {
      // datetime-local is in this browser's time zone; the API wants an instant.
      await api.post(path, { ...draft, sendAt: new Date(draft.when).toISOString() });
      setDraft(BLANK);
    });
  };

  return (
    <SectionCard title="Reminders">
      <form className="space-y-2" onSubmit={schedule}>
        <Select value={draft.phoneNumberId} onValueChange={(value) => set({ phoneNumberId: value })}>
          <SelectTrigger className="w-full" aria-label="From number">
            <SelectValue placeholder="From number" />
          </SelectTrigger>
          <SelectContent>
            {(numbers.data?.phoneNumbers ?? []).map((number) => (
              <SelectItem key={number.id} value={number.phoneNumberId}>
                {number.displayPhoneNumber}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={draft.type} onValueChange={(type) => set({ type })}>
          <SelectTrigger className="w-full" aria-label="Kind of message">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="text">Text (within 24 hours of their last message)</SelectItem>
            <SelectItem value="template">Template (any time)</SelectItem>
          </SelectContent>
        </Select>
        {draft.type === "text" ? (
          <Textarea
            aria-label="Reminder text"
            value={draft.text}
            onChange={(event) => set({ text: event.target.value })}
          />
        ) : (
          <Input
            aria-label="Template name"
            placeholder="Template name (en_US)"
            value={draft.templateName}
            onChange={(event) => set({ templateName: event.target.value })}
          />
        )}
        <Input
          type="datetime-local"
          aria-label="Send at"
          value={draft.when}
          onChange={(event) => set({ when: event.target.value })}
        />
        <Button type="submit" size="sm" disabled={!ready}>
          Schedule
        </Button>
      </form>
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}

      <ul className="mt-3 divide-y text-sm">
        {(list.data?.reminders ?? []).map((reminder) => (
          <li key={reminder.id} className="flex items-center justify-between gap-2 py-2">
            <span className="min-w-0">
              <span className="block truncate">{reminder.text ?? reminder.templateName}</span>
              <span className="text-xs text-muted-foreground">
                {formatDay(reminder.sendAt)} {formatTime(reminder.sendAt)} · {reminder.status}
                {reminder.error ? `: ${reminder.error}` : ""}
              </span>
            </span>
            {reminder.status === "scheduled" ? (
              <Button variant="ghost" size="sm" onClick={() => run(() => api.del(`${path}/${reminder.id}`))}>
                Cancel
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}
