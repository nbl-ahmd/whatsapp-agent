"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { AI_SERVICES, serviceOf } from "@/config/setupGuide";
import { HowTo } from "@/components/setup/HowTo";
import { ModelSelect } from "@/components/ModelSelect";
import { SecretField } from "@/components/SecretField";
import { ErrorAlert, LoadingRows, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const clean = (url) => String(url ?? "").replace(/\/+$/, "");

/** Catch the usual mix-ups before the provider answers with a riddle. */
function keyWarning(value = "", service) {
  const key = value.trim();
  if (/^EAA/.test(key)) return "This looks like a WhatsApp access token, not an AI key.";
  if (service === "gemini" && /^sk-/.test(key)) return "This looks like an OpenAI key. Choose OpenAI above, or paste a Google key.";
  if (service === "openai" && /^AIza/.test(key)) return "This looks like a Google key. Choose Google Gemini above, or paste an OpenAI key.";
  return null;
}

export default function AiSettingsPage() {
  const { isAdmin } = useAuth();
  const settings = useResource("/api/settings");
  const onboarding = useResource("/api/organizations/onboarding");
  const [draft, setDraft] = useState({});
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [tested, setTested] = useState(null);
  // Chats the AI dropped while it was broken.
  const [stuck, setStuck] = useState(0);

  if (settings.error) return <ErrorAlert error={settings.error} />;
  if (!settings.data) return <LoadingRows rows={4} />;
  const { ai, accountType } = settings.data;
  const included = ai.source.apiKey === "env";
  const waiting = !ai.apiKeyConfigured && onboarding.data?.aiWaiting;

  // Nothing chosen yet: suggest the service that is quickest to start with.
  const fresh = !ai.apiKeyConfigured && !ai.stored.baseUrl;
  const service = draft.service ?? (fresh ? "gemini" : serviceOf(ai.baseUrl));
  const baseUrl = draft.baseUrl ?? (draft.service || fresh ? AI_SERVICES[service].baseUrl : ai.baseUrl);
  const model = draft.model ?? (fresh ? AI_SERVICES[service].model : ai.model);
  const suggested = AI_SERVICES[service].model;
  // Another model helps only when this one is slow, unknown, overloaded or out of quota.
  const { reason, status } = error?.details ?? {};
  const modelTrouble = reason === "timeout" || status === 404 || status === 429 || status >= 500;
  const set = (values) => setDraft((current) => ({ ...current, ...values }));

  async function run(name, task) {
    setBusy(name);
    setError(null);
    setTested(null);
    setStuck(0);
    try {
      await task();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const test = async () => {
    const result = await api.post("/api/settings/test-ai", {});
    setTested(result);
    if (result.provider === "mock") return;
    // The AI works either way, so a failure here must not look like a failed test.
    const failed = await api.get("/api/conversations/ai-failed").catch(() => null);
    setStuck(failed?.total ?? 0);
  };

  const returnChats = () =>
    run("return", async () => {
      const { returned } = await api.post("/api/conversations/ai-failed/return", {});
      toast.success(returned === 1 ? "1 chat is back with the AI" : `${returned} chats are back with the AI`);
    });

  const save = (event) => {
    event.preventDefault();
    run("save", async () => {
      // A saved key only ever goes to the service it was made for.
      if (!draft.apiKey?.trim() && (!ai.stored.apiKey || clean(baseUrl) !== clean(ai.baseUrl))) {
        throw new Error(`Paste your ${service === "other" ? "" : `${AI_SERVICES[service].label} `}key first.`);
      }
      await api.patch("/api/settings", {
        ai: {
          provider: "openai",
          baseUrl,
          model: model.trim(),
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
    if (!window.confirm(accountType === "byok" ? "Remove the saved AI key? AI replies stop until you add another." : "Remove the saved AI key? Your agent goes back to the AI included in your account.")) return;
    run("remove", async () => {
      await api.patch("/api/settings", { ai: { apiKey: "" } });
      settings.reload();
    });
  };

  const form = (
    <form className="space-y-4" onSubmit={save}>
      <div className="space-y-1.5">
        <Label htmlFor="ai-service">Service</Label>
        <Select value={service} onValueChange={(next) => set({ service: next, baseUrl: undefined, model: AI_SERVICES[next].model })} disabled={!isAdmin}>
          <SelectTrigger id="ai-service" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(AI_SERVICES).map(([key, entry]) => (
              <SelectItem key={key} value={key}>
                {entry.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {AI_SERVICES[service].guide ? <HowTo key={service} id={AI_SERVICES[service].guide} open={!ai.stored.apiKey} /> : null}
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
        warning={keyWarning(draft.apiKey, service)}
      />

      <div className="space-y-1.5">
        <Label htmlFor="ai-model">Model</Label>
        <ModelSelect
          key={`${service}-${draft.picked ?? ""}`}
          id="ai-model"
          service={service}
          value={model}
          onChange={(next) => set({ model: next })}
          disabled={!isAdmin}
        />
        <p className="text-xs text-muted-foreground">
          {suggested ? "The suggested model is quick and low cost. Bigger ones can be slower. " : ""}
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
      {busy === "save" ? <p role="status" className="text-xs text-muted-foreground">Asking the AI a test question. This can take half a minute.</p> : null}
    </form>
  );

  return (
    <>
      <ErrorAlert error={error} />
      {modelTrouble && suggested && !included && model !== suggested ? (
        <Button type="button" variant="outline" size="sm" disabled={!isAdmin} onClick={() => set({ model: suggested, picked: suggested })}>
          Use {suggested} instead
        </Button>
      ) : null}
      {tested ? (
        <p role="status" className="flex items-center gap-2 text-sm">
          <CheckCircle2 className="size-4 text-emerald-600" />
          {tested.provider === "mock" ? "Practice mode: no real AI yet." : `Working. ${tested.model} answered.`}
        </p>
      ) : null}
      {stuck > 0 ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
          <p className="min-w-60 flex-1">
            {stuck === 1 ? "1 chat is" : `${stuck} chats are`} waiting for a person because the AI failed earlier. If you return{" "}
            {stuck === 1 ? "it" : "them"}, the AI answers from the customer&apos;s next message.
          </p>
          <Button type="button" size="sm" disabled={!isAdmin || busy !== null} onClick={returnChats}>
            Return to AI
          </Button>
        </div>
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
      ) : waiting ? (
        <SectionCard
          title="Waiting for our AI"
          description="You asked to use our AI. We check each request first. Until it is on, the AI does not answer customers."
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
