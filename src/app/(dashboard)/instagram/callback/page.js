"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { ErrorAlert } from "@/components/ui";
import { Button } from "@/components/ui/button";

/** Instagram sends the browser back here after the owner approves access. */
export default function InstagramCallbackPage() {
  const [message, setMessage] = useState("Connecting your account…");
  const [error, setError] = useState(null);
  const started = useRef(false);

  useEffect(() => {
    // The code works once, so never send it twice.
    if (started.current) return;
    started.current = true;

    const query = new URLSearchParams(window.location.search);
    const finish = async () => {
      if (!query.get("code")) throw new Error("Instagram access was not granted");
      const { accounts } = await api.post("/api/instagram/complete", {
        code: query.get("code"),
        state: query.get("state"),
      });
      return accounts
        .map(({ username, subscribed, comments }) => {
          if (!subscribed) {
            return `Connected @${username}, but messages are not subscribed. Connect again to retry.`;
          }
          return `Connected @${username}.${comments ? "" : " Comment events are not available yet."}`;
        })
        .join(" ");
    };
    finish()
      .then(setMessage)
      .catch((caught) => {
        setError(caught);
        setMessage("The account was not connected.");
      });
  }, []);

  return (
    <div className="space-y-4">
      <p role="status" className="text-sm">
        {message}
      </p>
      <ErrorAlert error={error} />
      <Button asChild size="sm">
        <Link href={error ? "/instagram/connection" : "/instagram"}>
          {error ? "Back to connection" : "Choose what runs automatically"}
        </Link>
      </Button>
    </div>
  );
}
