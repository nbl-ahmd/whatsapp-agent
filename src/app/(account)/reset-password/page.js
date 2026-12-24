"use client";

import Link from "next/link";
import { useState } from "react";
import { ErrorAlert } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { api } from "@/lib/api";
import { clearSession } from "@/lib/session";

export default function ResetPasswordPage() {
  const [newPassword, setNewPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const [done, setDone] = useState(false);

  async function submit(event) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      // The token sits after "#", so it is never sent anywhere but here.
      const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
      await api.post("/api/auth/reset-password", { token, newPassword }, { auth: false });
      clearSession();
      setDone(true);
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  if (done) {
    return (
      <>
        <h1 className="text-xl font-semibold tracking-tight">Password changed</h1>
        <p role="status" className="text-sm text-muted-foreground">
          You are signed out everywhere. Sign in with the new password.
        </p>
        <Button asChild className="w-full">
          <Link href="/login">Sign in</Link>
        </Button>
      </>
    );
  }

  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">Choose a new password</h1>
      <form onSubmit={submit} className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="new-password">New password</Label>
          <Input
            id="new-password"
            type="password"
            autoComplete="new-password"
            minLength={8}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            aria-describedby="password-hint"
            required
          />
          <p id="password-hint" className="text-xs text-muted-foreground">
            At least 8 characters. Every device is signed out.
          </p>
        </div>
        <ErrorAlert error={error} />
        <Button type="submit" className="w-full" disabled={pending}>
          Change password
        </Button>
      </form>
      <Link href="/forgot-password" className="inline-block text-sm text-primary hover:underline">
        Get a new link
      </Link>
    </>
  );
}
