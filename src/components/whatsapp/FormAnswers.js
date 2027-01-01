"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { EmptyState, ErrorAlert, LoadingRows, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const words = (name) => name.replaceAll("_", " ");

/** What customers filled in, newest first. */
export function FormAnswers() {
  const { data, error } = useResource("/api/whatsapp/flows/answers", { refreshMs: 30_000 });
  return (
    <SectionCard title="Answers" description="The latest 200 forms your customers filled in.">
      {error && !data ? (
        <ErrorAlert error={error} />
      ) : !data ? (
        <LoadingRows rows={2} />
      ) : data.answers.length === 0 ? (
        <EmptyState title="No answers yet" description="They appear here as soon as a customer sends a form back." />
      ) : (
        <ul className="divide-y text-sm">
          {data.answers.map((entry) => (
            <li key={entry.id} className="py-3 first:pt-0 last:pb-0">
              <div className="flex flex-wrap justify-between gap-x-4">
                <Link
                  href={entry.conversationId ? `/inbox?chat=${entry.conversationId}` : "/contacts"}
                  className="font-medium hover:underline"
                >
                  {entry.contact.name ?? entry.contact.profileName ?? `+${entry.contact.waId}`}
                </Link>
                <p className="text-muted-foreground">
                  {entry.form ? `${entry.form}, ` : ""}
                  {formatDateTime(entry.completedAt)}
                </p>
              </div>
              <dl className="mt-1.5 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
                {entry.answers.map(({ name, value }) => (
                  <div key={name} className="contents">
                    <dt className="text-muted-foreground first-letter:uppercase">{words(name)}</dt>
                    <dd className="break-words whitespace-pre-line">{value || "Left empty"}</dd>
                  </div>
                ))}
              </dl>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

const PLACES = [
  { value: "", label: "Only keep it here" },
  { value: "contact.name", label: "Customer's name" },
  { value: "contact.email", label: "Customer's email" },
  { value: "attribute", label: "Customer details, as…" },
  { value: "variable", label: "This chat, for rules, as…" },
];

const toRow = (field, mapping) => {
  const to = mapping.find((entry) => entry.field === field)?.to ?? "";
  const [kind, key] = to.split(".");
  const own = kind === "attribute" || kind === "variable";
  return { field, place: own ? kind : to, key: own ? key : field.toLowerCase().replace(/[^a-z0-9_]+/g, "_") };
};

/** Choose where each answer of one form is saved. */
export function FormSettings({ flow, phoneNumberId, onClose }) {
  const path = `/api/whatsapp/flows/${encodeURIComponent(flow.id)}/settings`;
  const [rows, setRows] = useState(null);
  const [crm, setCrm] = useState({ on: false, connected: false });
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let current = true;
    api
      .get(`${path}?phoneNumberId=${encodeURIComponent(phoneNumberId)}`)
      .then((loaded) => {
        if (!current) return;
        setRows(loaded.fields.map((field) => toRow(field, loaded.mapping)));
        setCrm({ on: loaded.sendToCrm, connected: loaded.crmConnected });
      })
      .catch((caught) => current && setError(caught));
    return () => {
      current = false;
    };
  }, [path, phoneNumberId]);

  const change = (field, values) => setRows(rows.map((row) => (row.field === field ? { ...row, ...values } : row)));

  async function save(event) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await api.patch(path, {
        name: flow.name,
        sendToCrm: crm.on,
        mapping: rows
          .filter((row) => row.place)
          .map(({ field, place, key }) => ({ field, to: place.includes(".") ? place : `${place}.${key}` })),
      });
      toast.success("Saved");
      onClose();
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  return (
    <SectionCard
      title={`Where answers go: ${flow.name}`}
      description="Every answer is kept under Answers. You can also save some of them elsewhere."
      action={
        <Button variant="ghost" size="sm" onClick={onClose}>
          Close
        </Button>
      }
    >
      {error ? <ErrorAlert error={error} /> : null}
      {!rows ? (
        error ? null : <LoadingRows rows={3} />
      ) : (
        <form onSubmit={save} className="space-y-4 text-sm">
          {rows.length === 0 ? <p className="text-muted-foreground">This form sends no answers of its own.</p> : null}
          {rows.map(({ field, place, key }) => (
            <div key={field} className="grid items-center gap-2 sm:grid-cols-3">
              <Label htmlFor={`place-${field}`} className="first-letter:uppercase">
                {words(field)}
              </Label>
              <select
                id={`place-${field}`}
                className="h-9 rounded-md border bg-background px-2"
                value={place}
                onChange={(event) => change(field, { place: event.target.value })}
              >
                {PLACES.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              {place === "attribute" || place === "variable" ? (
                <Input
                  aria-label={`Name for ${words(field)}`}
                  value={key}
                  required
                  pattern="[a-z][a-z0-9_]*"
                  title="Small letters, numbers and _"
                  onChange={(event) => change(field, { key: event.target.value })}
                />
              ) : null}
            </div>
          ))}
          <div className="flex items-center justify-between gap-4 border-t pt-4">
            <div>
              <Label htmlFor="form-crm">Send to your CRM as a lead</Label>
              <p className="text-muted-foreground">
                {crm.connected ? "Forms about health are never sent." : "Connect a CRM under Integrations first."}
              </p>
            </div>
            <Switch
              id="form-crm"
              checked={crm.on}
              disabled={!crm.connected && !crm.on}
              onCheckedChange={(on) => setCrm({ ...crm, on })}
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={pending}>
              Save
            </Button>
          </div>
        </form>
      )}
    </SectionCard>
  );
}
