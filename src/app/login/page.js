"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Loader2, MessageCircle, ShieldCheck, Workflow, Sparkles } from "lucide-react";
import { LegalLinks } from "@/components/LegalLinks";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ACCOUNT_TYPE_NAMES } from "@/config/accountTypes";
import { returnPath } from "@/lib/returnPath";

/**
 * The way in. A brand panel states the promise; the card takes the credentials.
 */

const PROMISES = [
  { icon: Sparkles, title: "AI replies", body: "Answers from what you teach it about your business." },
  { icon: Workflow, title: "Auto-replies", body: "Fixed answers, welcome messages and comment to DM." },
  { icon: ShieldCheck, title: "You stay in charge", body: "Take over any chat, or switch anything off." },
];

const ACCOUNT_TYPES = [
  {
    value: "byok",
    title: ACCOUNT_TYPE_NAMES.byok,
    body: "Connect your own Meta and AI accounts with our step-by-step guide. You pay each of them directly. Ready today.",
  },
  {
    value: "ai_included",
    title: ACCOUNT_TYPE_NAMES.ai_included,
    body: "Connect your own Meta account, and the AI comes with it. You pay Meta directly. We approve each account first, and you can set up the rest while you wait.",
  },
  {
    value: "managed",
    title: ACCOUNT_TYPE_NAMES.managed,
    body: "We do the setup and include the AI. Meta still charges you for messages. Not open yet: you join the waiting list and can set up yourself until then.",
  },
];

export default function LoginPage() {
  const router = useRouter();
  const { status, signIn, register } = useAuth();
  const [mode, setMode] = useState("signin");
  // A new account starts with the guide, because nothing works without its keys.
  const destination = useRef(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [form, setForm] = useState({
    email: "",
    password: "",
    name: "",
    organizationName: "",
    accountType: "byok",
  });

  useEffect(() => {
    if (status !== "signed-in") return;
    router.replace(destination.current ?? returnPath(window.location.search, window.location.origin));
  }, [status, router]);

  const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function submit(event) {
    event.preventDefault();
    setPending(true);
    setError(null);

    try {
      if (mode === "register") {
        destination.current = "/setup";
        await register({
          organizationName: form.organizationName,
          name: form.name,
          email: form.email,
          password: form.password,
          wantsManaged: form.accountType === "managed",
          wantsAi: form.accountType === "ai_included",
        });
      } else {
        destination.current = returnPath(window.location.search, window.location.origin);
        await signIn(form.email, form.password);
      }
      router.replace(destination.current);
    } catch (caught) {
      setError(caught?.message || "That did not work. Try again.");
      setPending(false);
    }
  }

  return (
    <div className="grid min-h-dvh lg:grid-cols-2">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-zinc-950 p-10 text-white lg:flex">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_120%_at_0%_0%,rgba(79,70,229,0.55),transparent_55%),radial-gradient(120%_120%_at_100%_100%,rgba(139,92,246,0.45),transparent_55%)]"
        />

        <div className="relative flex items-center gap-2.5">
          <span className="grid size-9 place-items-center rounded-xl bg-white/10 backdrop-blur">
            <MessageCircle className="size-4.5" />
          </span>
          <div className="leading-tight">
            <p className="text-sm font-semibold">WhatsApp Agent</p>
            <p className="text-xs text-white/60">WhatsApp and Instagram, answered</p>
          </div>
        </div>

        <div className="relative max-w-md">
          <h2 className="text-4xl font-semibold tracking-tight">
            Answer every customer on WhatsApp and Instagram.
          </h2>
          <p className="mt-3 text-sm text-white/70">
            One inbox for both. The AI and your auto-replies handle the routine, and pass the rest to you.
          </p>

          <div className="mt-8 space-y-3">
            {PROMISES.map((item) => (
              <div key={item.title} className="flex gap-3">
                <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-white/10">
                  <item.icon className="size-4" />
                </span>
                <p className="text-sm text-white/70">
                  <span className="block font-medium text-white">{item.title}</span>
                  {item.body}
                </p>
              </div>
            ))}
          </div>
        </div>

        <p className="relative text-xs text-white/60">Your keys are stored encrypted and never shown again.</p>
      </section>

      <section className="grid place-content-center justify-items-center gap-5 bg-background p-6">
        <Card className="w-full max-w-sm gap-6 py-6 sm:w-96">
          <CardContent className="space-y-5">
            <div className="flex items-center gap-2.5 lg:hidden">
              <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
                <MessageCircle className="size-4" />
              </span>
              <span className="text-sm font-semibold">WhatsApp Agent</span>
            </div>

            <div>
              <h1 className="text-xl font-semibold tracking-tight">
                {mode === "signin" ? "Welcome back" : "Create your account"}
              </h1>
              <p className="mt-1 text-sm text-muted-foreground">
                {mode === "signin"
                  ? "Sign in to your account."
                  : "Try everything with a practice number before you connect a real one."}
              </p>
            </div>

            <Tabs value={mode} onValueChange={setMode}>
              <TabsList className="w-full">
                <TabsTrigger value="signin" className="flex-1">
                  Sign in
                </TabsTrigger>
                <TabsTrigger value="register" className="flex-1">
                  Create account
                </TabsTrigger>
              </TabsList>
            </Tabs>

            <form onSubmit={submit} className="space-y-4">
              {mode === "register" ? (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor="organizationName">Business name</Label>
                    <Input
                      id="organizationName"
                      value={form.organizationName}
                      onChange={update("organizationName")}
                      placeholder="Acme Retail"
                      required
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="name">Your name</Label>
                    <Input
                      id="name"
                      value={form.name}
                      onChange={update("name")}
                      placeholder="Ada Owner"
                      required
                    />
                  </div>
                  <fieldset className="space-y-2">
                    <legend className="mb-1.5 text-sm font-medium">How do you want to get set up?</legend>
                    {ACCOUNT_TYPES.map((type) => (
                      <label
                        key={type.value}
                        className="flex cursor-pointer gap-3 rounded-lg border p-3 has-checked:border-primary has-checked:bg-primary/5 has-focus-visible:ring-3 has-focus-visible:ring-ring/50"
                      >
                        <input
                          type="radio"
                          name="accountType"
                          value={type.value}
                          checked={form.accountType === type.value}
                          onChange={update("accountType")}
                          className="mt-0.5 accent-primary outline-none"
                        />
                        <span className="text-sm">
                          <span className="block font-medium">{type.title}</span>
                          <span className="text-muted-foreground">{type.body}</span>
                        </span>
                      </label>
                    ))}
                  </fieldset>
                </>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="email">Email</Label>
                <Input
                  id="email"
                  type="email"
                  value={form.email}
                  onChange={update("email")}
                  placeholder="you@company.com"
                  autoComplete="email"
                  required
                />
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <Label htmlFor="password">Password</Label>
                  {mode === "signin" ? (
                    <Link href="/forgot-password" className="text-sm text-primary hover:underline">
                      Forgot password?
                    </Link>
                  ) : null}
                </div>
                <Input
                  id="password"
                  type="password"
                  value={form.password}
                  onChange={update("password")}
                  placeholder="••••••••"
                  autoComplete={mode === "signin" ? "current-password" : "new-password"}
                  required
                />
              </div>

              {error ? (
                <p
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-700 dark:border-rose-500/20 dark:bg-rose-500/10 dark:text-rose-300"
                >
                  {error}
                </p>
              ) : null}

              <Button type="submit" className="w-full" disabled={pending}>
                {pending ? <Loader2 className="size-4 animate-spin" /> : null}
                {mode === "signin" ? "Sign in" : "Create account"}
              </Button>
              {mode === "register" ? (
                <p className="text-xs text-muted-foreground">
                  By creating an account you accept the{" "}
                  <Link href="/terms" className="underline">
                    terms
                  </Link>{" "}
                  and have read the{" "}
                  <Link href="/privacy" className="underline">
                    privacy policy
                  </Link>
                  .
                </p>
              ) : null}
            </form>
          </CardContent>
        </Card>
        <LegalLinks />
      </section>
    </div>
  );
}
