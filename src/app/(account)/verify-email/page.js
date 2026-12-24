"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ErrorAlert } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { readSession, writeSession } from "@/lib/session";

export default function VerifyEmailPage() {
  const [state, setState] = useState({ done: false, error: null });
  const started = useRef(false);

  useEffect(() => {
    // The link works once, so never send it twice.
    if (started.current) return;
    started.current = true;
    const token = new URLSearchParams(window.location.hash.slice(1)).get("token");
    api
      .post("/api/auth/verify-email", { token }, { auth: false })
      .then(() => {
        const session = readSession();
        if (session) {
          writeSession({ ...session, user: { ...session.user, needsEmailVerification: false } });
        }
        setState({ done: true, error: null });
      })
      .catch((error) => setState({ done: false, error }));
  }, []);

  return (
    <>
      <h1 className="text-xl font-semibold tracking-tight">
        {state.done ? "Email confirmed" : state.error ? "That did not work" : "Confirming your email…"}
      </h1>
      <ErrorAlert error={state.error} />
      {state.error ? (
        <p className="text-sm text-muted-foreground">Sign in, and use the notice at the top to get a new link.</p>
      ) : null}
      {state.done || state.error ? (
        <Button asChild className="w-full">
          <Link href="/dashboard">Open the app</Link>
        </Button>
      ) : null}
    </>
  );
}
