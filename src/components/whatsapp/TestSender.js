"use client";

import Link from "next/link";
import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { Check, CircleAlert, Loader2, RefreshCw, Send } from "lucide-react";
import { api } from "@/lib/api";
import { ErrorAlert, SectionCard } from "@/components/ui";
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
import { Textarea } from "@/components/ui/textarea";

/** Try the number out: send a real message, or play the customer on a practice number. */
export function TestSender({ numbers: list }) {
  // The Templates page links here with the template already chosen.
  const query = useSearchParams();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [test, setTest] = useState({
    to: "",
    text: "Hello! This is a test message.",
    numberId: "",
    type: query.get("template") ? "template" : "text",
    mediaLink: "",
    filename: "",
    templateName: query.get("template") ?? "",
    templateLanguage: query.get("language") ?? "en_US",
    components: "",
  });
  const [testResult, setTestResult] = useState(null);
  const [inbound, setInbound] = useState({ from: "15550001111", text: "Hi, what do you offer?" });
  const [inboundResult, setInboundResult] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [templatesFor, setTemplatesFor] = useState(null);
  const [templatesPending, setTemplatesPending] = useState(false);
  const [templatesError, setTemplatesError] = useState(null);

  const numberId = test.numberId || list[0]?.id || "";
  const selectedNumber = list.find((row) => row.id === numberId) ?? null;
  const templatesLoaded = Boolean(templatesFor) && templatesFor === selectedNumber?.phoneNumberId;

  async function loadTemplates() {
    if (!selectedNumber) return;
    setTemplatesPending(true);
    setTemplatesError(null);
    try {
      const result = await api.get(
        `/api/whatsapp/templates?phoneNumberId=${encodeURIComponent(selectedNumber.phoneNumberId)}`,
      );
      setTemplates(result.templates ?? []);
      setTemplatesFor(selectedNumber.phoneNumberId);
      if ((result.templates ?? []).length === 0) {
        setTemplatesError("This number has no templates yet. Create one on the Templates page.");
      }
    } catch (caught) {
      setTemplates([]);
      setTemplatesFor(null);
      setTemplatesError(caught?.message ?? "Could not load templates from Meta");
    } finally {
      setTemplatesPending(false);
    }
  }

  async function sendTest(event) {
    event.preventDefault();
    setPending(true);
    setError(null);
    setTestResult(null);
    try {
      const number = list.find((row) => row.id === numberId);
      const payload = {
        to: test.to,
        type: test.type,
        ...(number ? { phoneNumberId: number.phoneNumberId } : {}),
      };

      if (test.type === "text") {
        payload.text = test.text;
      } else if (test.type === "image" || test.type === "document") {
        payload.media = {
          link: test.mediaLink,
          caption: test.text || undefined,
          ...(test.type === "document" && test.filename ? { filename: test.filename } : {}),
        };
      } else if (test.type === "template") {
        payload.template = {
          name: test.templateName,
          language: test.templateLanguage || "en_US",
          ...(test.components.trim() ? { components: JSON.parse(test.components) } : {}),
        };
      }

      const result = await api.post("/api/whatsapp/messages", payload);
      setTestResult(result);
    } catch (caught) {
      setError(caught?.message ?? "The message did not send");
    } finally {
      setPending(false);
    }
  }

  async function simulateInbound(event) {
    event.preventDefault();
    if (!selectedNumber) return;
    setPending(true);
    setError(null);
    setInboundResult(null);
    try {
      const result = await api.post("/api/whatsapp/test-inbound", {
        phoneNumberId: selectedNumber.id,
        from: inbound.from,
        text: inbound.text,
      });
      setInboundResult(result);
    } catch (caught) {
      setError(caught?.message ?? "Could not simulate an inbound message");
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="max-w-2xl space-y-5">
      <ErrorAlert error={error} />
      {selectedNumber?.providerMode === "simulator" ? (
        <SectionCard
          title="Pretend to be a customer"
          description="Your auto-replies and AI answer as they would for real. Nothing leaves this app."
        >
          <form className="space-y-3" onSubmit={simulateInbound}>
            <div className="space-y-1.5">
              <Label htmlFor="inbound-from">Customer phone</Label>
              <Input
                id="inbound-from"
                value={inbound.from}
                onChange={(event) => setInbound({ ...inbound, from: event.target.value })}
                placeholder="15550001111"
                required
              />
              <p className="text-xs text-muted-foreground">
                Digits only. Any made-up number works.
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="inbound-text">Message</Label>
              <Textarea
                id="inbound-text"
                value={inbound.text}
                onChange={(event) => setInbound({ ...inbound, text: event.target.value })}
                required
              />
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={pending}>
                {pending ? <Loader2 className="animate-spin" /> : null}
                Send as customer
              </Button>
            </div>
            {inboundResult?.message ? (
              <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300">
                Received.{" "}
                <Link href="/inbox" className="font-medium underline underline-offset-2">
                  See the reply in the inbox
                </Link>
              </p>
            ) : null}
          </form>
        </SectionCard>
      ) : null}

      <SectionCard title="Send a message" description="From your business number to a phone">
        <form className="space-y-4" onSubmit={sendTest}>
          <div className="space-y-1.5">
            <Label htmlFor="test-from">From number</Label>
            <Select
              value={numberId}
              onValueChange={(value) => setTest({ ...test, numberId: value })}
            >
              <SelectTrigger id="test-from" className="w-full">
                <SelectValue placeholder="No number" />
              </SelectTrigger>
              <SelectContent>
                {list.map((number) => (
                  <SelectItem key={number.id} value={number.id}>
                    {number.displayPhoneNumber}
                    {number.providerMode === "simulator" ? " · practice" : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="test-type">Message type</Label>
            <Select
              value={test.type}
              onValueChange={(value) => setTest({ ...test, type: value })}
            >
              <SelectTrigger id="test-type" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="text">Text</SelectItem>
                <SelectItem value="image">Image</SelectItem>
                <SelectItem value="document">Document</SelectItem>
                <SelectItem value="template">Template</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="test-to">Recipient</Label>
            <Input
              id="test-to"
              value={test.to}
              onChange={(event) => setTest({ ...test, to: event.target.value })}
              placeholder="+15550101"
              required
            />
            <p className="text-xs text-muted-foreground">
              For a Meta test number, only approved recipients receive it.
            </p>
          </div>

          {test.type === "image" || test.type === "document" ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="test-media">Media URL</Label>
                <Input
                  id="test-media"
                  type="url"
                  value={test.mediaLink}
                  onChange={(event) => setTest({ ...test, mediaLink: event.target.value })}
                  placeholder="https://cdn.example.com/file.jpg"
                  required
                />
                <p className="text-xs text-muted-foreground">
                  Must be publicly reachable by Meta over HTTPS.
                </p>
              </div>
              {test.type === "document" ? (
                <div className="space-y-1.5">
                  <Label htmlFor="test-filename">Filename (optional)</Label>
                  <Input
                    id="test-filename"
                    value={test.filename}
                    onChange={(event) => setTest({ ...test, filename: event.target.value })}
                    placeholder="invoice.pdf"
                  />
                </div>
              ) : null}
            </>
          ) : null}

          {test.type === "template" ? (
            <>
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <Label htmlFor="test-template-pick">Approved template</Label>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={templatesPending || !selectedNumber}
                    onClick={loadTemplates}
                  >
                    {templatesPending ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                    {templatesLoaded ? "Reload from Meta" : "Load from Meta"}
                  </Button>
                </div>
                {templatesLoaded && templates.length > 0 ? (
                  <Select
                    value={`${test.templateName}:${test.templateLanguage}`}
                    onValueChange={(value) => {
                      const picked = templates.find(
                        (template) =>
                          `${template.name}:${template.language}` === value,
                      );
                      if (picked) {
                        setTest((current) => ({
                          ...current,
                          templateName: picked.name,
                          templateLanguage: picked.language,
                        }));
                      }
                    }}
                  >
                    <SelectTrigger id="test-template-pick" className="w-full">
                      <SelectValue placeholder="Choose a template" />
                    </SelectTrigger>
                    <SelectContent>
                      {templates.map((template) => (
                        <SelectItem
                          key={`${template.name}:${template.language}`}
                          value={`${template.name}:${template.language}`}
                        >
                          {template.name} · {template.language} ·{" "}
                          {template.category ?? "uncategorised"} · {template.status ?? "unknown"}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    Templates are kept by Meta. Load the ones for this number,
                    or type the name and language by hand.
                  </p>
                )}
                {templatesError ? (
                  <p className="flex items-start gap-1.5 text-xs text-rose-700 dark:text-rose-300">
                    <CircleAlert className="mt-0.5 size-3.5 shrink-0" />
                    {templatesError}
                  </p>
                ) : null}
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="test-template">Template name</Label>
                  <Input
                    id="test-template"
                    value={test.templateName}
                    onChange={(event) => setTest({ ...test, templateName: event.target.value })}
                    placeholder="order_update"
                    required
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="test-language">Language</Label>
                  <Input
                    id="test-language"
                    value={test.templateLanguage}
                    onChange={(event) =>
                      setTest({ ...test, templateLanguage: event.target.value })
                    }
                    placeholder="en_US"
                    required
                  />
                </div>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="test-components">Values for the template (JSON, optional)</Label>
                <Textarea
                  id="test-components"
                  value={test.components}
                  onChange={(event) => setTest({ ...test, components: event.target.value })}
                  placeholder='[{"type":"body","parameters":[{"type":"text","text":"Ada"}]}]'
                  className="font-mono text-xs"
                />
              </div>
            </>
          ) : null}

          <div className="space-y-1.5">
            <Label htmlFor="test-text">
              {test.type === "text" ? "Text" : test.type === "template" ? "Note (not sent)" : "Caption"}
            </Label>
            <Textarea
              id="test-text"
              value={test.text}
              onChange={(event) => setTest({ ...test, text: event.target.value })}
              required={test.type === "text"}
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={pending || list.length === 0}>
              <Send />
              Send
            </Button>
          </div>
          {testResult ? (
            <div className="flex items-start gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 dark:border-emerald-500/20 dark:bg-emerald-500/10 dark:text-emerald-300">
              <Check className="mt-0.5 size-3.5 shrink-0" />
              <span>
                <span className="font-semibold">Sent</span> · {testResult.message?.status} · id{" "}
                {testResult.message?.externalMessageId ?? testResult.message?.id}
              </span>
            </div>
          ) : null}
        </form>
      </SectionCard>
    </div>
  );
}
