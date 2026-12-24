"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, ExternalLink, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { SecretField } from "@/components/SecretField";
import { ErrorAlert, LoadingRows, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

/** Services that speak the OpenAI format. Choosing one fills in its address. */
const SERVICES = {
  gemini: {
    label: "Google Gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    keys: "https://aistudio.google.com/apikey",
  },
  openai: {
    label: "OpenAI",
    baseUrl: "https://api.openai.com/v1",
    keys: "https://platform.openai.com/api-keys",
  },
  other: { label: "Another service", baseUrl: "" },
};

const clean = (url) => String(url ?? "").replace(/\/+$/, "");
const serviceOf = (baseUrl) =>
  Object.keys(SERVICES).find((key) => SERVICES[key].baseUrl === clean(baseUrl)) ?? "other";

export default function AiSettingsPage() {
  const { isAdmin } = useAuth();
  const settings = useResource("/api/settings");
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [tested, setTested] = useState(null);

  if (settings.error) return <ErrorAlert error={settings.error} />;
  if (!settings.data) return <LoadingRows rows={4} />;
  const { ai, accountType } = settings.data;
  const included = accountType === "managed" && ai.source.apiKey === "env";

  const service = draft.service ?? serviceOf(ai.baseUrl);
  const baseUrl = draft.baseUrl ?? (draft.service ? SERVICES[service].baseUrl : ai.baseUrl);
  const model = draft.model ?? ai.model;
  const set = (values) => setDraft((current) => ({ ...current, ...values }));

  async function run(name, task) {
    setBusy(name);
    setError(null);
    setTested(null);
    try {
      await task();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const test = async () => setTested(await api.post("/api/settings/test-ai", {}));

  const save = (event) => {
    event.preventDefault();
    run("save", async () => {
      await api.patch("/api/settings", {
        ai: {
          provider: "openai",
          baseUrl,
          model,
          ...(draft.apiKey?.trim() ? { apiKey: draft.apiKey.trim() } : {}),
        },
      });
      setDraft({});
      settings.reload();
      // Prove it now rather than when the first customer writes.
      await test();
      toast.success("Saved, and the AI answered");
    });
  };

  const removeKey = () => {
    if (!window.confirm("Remove the saved AI key? AI replies stop until you add another.")) return;
    run("remove", async () => {
      await api.patch("/api/settings", { ai: { apiKey: "" } });
      settings.reload();
    });
  };

  const form = (
    <form className="space-y-4" onSubmit={save}>
      <div className="space-y-1.5">
        <Label htmlFor="ai-service">Service</Label>
        <Select value={service} onValueChange={(next) => set({ service: next, baseUrl: undefined, model: "" })} disabled={!isAdmin}>
          <SelectTrigger id="ai-service" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(SERVICES).map(([key, entry]) => (
              <SelectItem key={key} value={key}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {SERVICES[service].keys ? (
          <a
            href={SERVICES[service].keys}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
          >
            Get a key <ExternalLink className="size-3" />
          </a>
        ) : null}
      </div>

      {service === "other" ? (
        <div className="space-y-1.5">
          <Label htmlFor="ai-base">Address</Label>
          <Input
            id="ai-base"
            type="url"
            required
            value={baseUrl}
            onChange={(event) => set({ service: "other", baseUrl: event.target.value })}
            placeholder="https://"
            disabled={!isAdmin}
          />
          <p className="text-xs text-muted-foreground">Any service that works the way OpenAI&apos;s does.</p>
        </div>
      ) : null}

      <SecretField
        id="ai-key"
        label="API key"
        stored={ai.stored.apiKey}
        value={draft.apiKey}
        onChange={(apiKey) => set({ apiKey })}
        onClear={removeKey}
        disabled={!isAdmin}
      />

      <div className="space-y-1.5">
        <Label htmlFor="ai-model">Model</Label>
        <Input
          id="ai-model"
          required
          value={model}
          onChange={(event) => set({ model: event.target.value })}
          placeholder="The model's exact name, from your provider's list"
          disabled={!isAdmin}
        />
        <p className="text-xs text-muted-foreground">
          An agent can use a different model. Set that on{" "}
          <Link href="/ai-agents" className="font-medium text-primary hover:underline">
            AI agents
          </Link>
          .
        </p>
      </div>

      <Button type="submit" disabled={!isAdmin || busy !== null}>
        {busy === "save" ? <Loader2 className="animate-spin" /> : null}
        Save and test
      </Button>
    </form>
  );

  return (
    <>
      <ErrorAlert error={error} />
      {tested ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <CheckCircle2 className="size-4 text-emerald-600" />
          {tested.provider === "mock" ? "Practice mode: no real AI yet." : `Working. ${tested.model} answered.`}
        </p>
      ) : null}

      {included ? (
        <SectionCard
          title="AI is included in your account"
          description={`Your agent uses ${ai.model}.`}
          action={
            <Button size="sm" variant="outline" disabled={!isAdmin || busy !== null} onClick={() => run("test", test)}>
              {busy === "test" ? <Loader2 className="animate-spin" /> : null}
              Test it
            </Button>
          }
        >
          <details>
            <summary className="cursor-pointer text-sm font-medium">Use your own key instead</summary>
            <div className="mt-4">{form}</div>
          </details>
        </SectionCard>
      ) : (
        <SectionCard
          title="AI provider"
          description={
            ai.ready
              ? "Your agent answers with this account. The provider bills you directly."
              : "Your agent needs an AI account to answer customers. Until then it stays quiet."
          }
        >
          {form}
        </SectionCard>
      )}
    </>
  );
}
