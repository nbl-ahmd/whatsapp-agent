"use client";

import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { ErrorAlert, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";

const KINDS = {
  agent: ["AI agent", "/ai-agents"],
  rule: ["Rule", "/automations"],
  knowledge: ["Knowledge", "/knowledge"],
};

/** Ready-made content for a kind of business, shown in full before it is added. */
export function QuickStarts() {
  const { data, error, reload } = useResource("/api/presets");
  const [key, setKey] = useState(null);
  const [pending, setPending] = useState(false);
  const chosen = data?.quickStarts.find((entry) => entry.key === key);
  const complete = chosen?.items.every(({ exists }) => exists);

  async function add() {
    setPending(true);
    try {
      await api.post(`/api/presets/${key}`);
      toast.success("Added, and switched off. Fill in the blanks, then switch on what you want.");
      await reload();
    } catch (caught) {
      toast.error(caught.message);
    } finally {
      setPending(false);
    }
  }

  if (error && !data) return <ErrorAlert error={error} />;
  if (!data) return null;

  return (
    <SectionCard
      title="Start from a ready-made set"
      description="Look through it first. Everything is added switched off, and nothing you made is changed."
    >
      <div className="flex flex-wrap gap-2">
        {data.quickStarts.map((entry) => (
          <Button
            key={entry.key}
            size="sm"
            variant={entry.key === key ? "default" : "outline"}
            aria-pressed={entry.key === key}
            onClick={() => setKey(entry.key === key ? null : entry.key)}
          >
            {entry.label}
          </Button>
        ))}
      </div>
      {chosen ? (
        <div className="mt-4 space-y-4 text-sm">
          <p>{chosen.description}</p>
          <ul className="divide-y border-y">
            {chosen.items.map((item) => (
              <li key={`${item.kind}-${item.name}`} className="py-2.5">
                <p className="font-medium">{item.name}</p>
                <p className="text-muted-foreground">
                  {KINDS[item.kind][0]}
                  {item.exists ? (
                    <>
                      {" · "}
                      <Link href={KINDS[item.kind][1]} className="underline underline-offset-2">
                        you have this
                      </Link>
                    </>
                  ) : null}
                </p>
                <p className="mt-1 whitespace-pre-line text-muted-foreground">{item.text}</p>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground">
            Only one AI agent answers. To use the new one, switch it on and switch your current one off.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" disabled={pending || complete} onClick={add}>
              {complete ? "Added" : "Add, switched off"}
            </Button>
            <Link href="/whatsapp/forms" className="underline underline-offset-2">
              Add the form: {chosen.form.label}
            </Link>
          </div>
        </div>
      ) : null}
    </SectionCard>
  );
}
