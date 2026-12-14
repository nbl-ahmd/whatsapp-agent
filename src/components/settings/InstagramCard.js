"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { ErrorAlert, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";

const TONE = { connected: "green", reconnect_required: "amber", disconnected: "zinc" };

/** Connect an Instagram Business or Creator account. */
export function InstagramCard() {
  const { data, error: loadError, reload } = useResource("/api/instagram/accounts");
  const [error, setError] = useState(null);
  const [pending, setPending] = useState(false);

  async function run(action) {
    setPending(true);
    setError(null);
    try {
      await action();
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  const connect = () =>
    run(async () => {
      const { url } = await api.post("/api/instagram/connect", {});
      window.location.assign(url);
    });

  return (
    <SectionCard title="Instagram">
      <ErrorAlert error={error || loadError} />
      <p className="text-sm text-muted-foreground">
        Connect a Business or Creator account. Messaging on Instagram is not available yet.
      </p>
      <ul className="my-3 divide-y text-sm">
        {(data?.accounts ?? []).map((account) => (
          <li key={account.id} className="flex items-center gap-3 py-2">
            <span className="flex-1">
              <span className="block font-medium">@{account.username}</span>
              <span className="text-xs text-muted-foreground">
                {account.lastEventAt
                  ? `Last event ${new Date(account.lastEventAt).toLocaleString()}`
                  : "No events received yet"}
              </span>
            </span>
            <StatusBadge tone={TONE[account.status]}>{account.status}</StatusBadge>
            {account.status === "disconnected" ? null : (
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() =>
                  run(async () => {
                    await api.del(`/api/instagram/accounts/${account.id}`);
                    reload();
                  })
                }
              >
                Disconnect
              </Button>
            )}
          </li>
        ))}
      </ul>
      <Button size="sm" disabled={pending || !data?.configured} onClick={connect}>
        Connect Instagram
      </Button>
      {data && !data.configured ? (
        <p className="mt-2 text-xs text-muted-foreground">
          The server needs its Instagram app ID, secret and configuration ID first. Redirect URL to register in Meta:{" "}
          <span className="break-all font-mono">{data.redirectUri}</span>
        </p>
      ) : null}
    </SectionCard>
  );
}
