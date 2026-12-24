"use client";

import Link from "next/link";
import { useState } from "react";
import { ErrorAlert } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OPERATOR } from "@/config/operator";
import { api } from "@/lib/api";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  async function submit(event) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      setResult(await api.post("/api/auth/forgot-password", { email }, { auth: false }));
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">Forgot your password?</h1>
      {result ? (
        <p role="status" className="text-sm text-muted-foreground">
          {result.emailEnabled ? (
            <>
              If <span className="font-medium break-all text-foreground">{email}</span> has an account, a link is on
              its way. It works once, for one hour. Check your spam folder too.
            </>
          ) : (
            <>
              Reset emails are not switched on yet. Write to{" "}
              <a className="break-all text-primary underline" href={`mailto:${OPERATOR.email}`}>
                {OPERATOR.email}
              </a>{" "}
              from your account&apos;s address, or ask an admin of your team to set a new password.
            </>
          )}
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4">
          <p className="text-sm text-muted-foreground">We will email you a link to choose a new one.</p>
          <div className="space-y-1.5">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              required
            />
          </div>
          <ErrorAlert error={error} />
          <Button type="submit" className="w-full" disabled={pending}>
            Send the link
          </Button>
        </form>
      )}
      <Link href="/login" className="inline-block text-sm text-primary hover:underline">
        Back to sign in
      </Link>
    </>
  );
}
