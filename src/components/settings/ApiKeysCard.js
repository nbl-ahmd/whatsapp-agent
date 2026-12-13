"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { formatRelative } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/** Server-to-server keys for this organization. A new key is shown only once. */
export function ApiKeysCard() {
  const keys = useResource("/api/settings/api-keys");
  const [name, setName] = useState("");
  const [fresh, setFresh] = useState(null);
  const [error, setError] = useState(null);

  async function run(action) {
    setError(null);
    try {
      await action();
      keys.reload();
    } catch (caught) {
      setError(caught?.message ?? "That did not work");
    }
  }

  const create = (event) => {
    event.preventDefault();
    run(async () => {
      const result = await api.post("/api/settings/api-keys", { name });
      setFresh(result.apiKey.key);
      setName("");
    });
  };

  return (
    <Card>
      <CardContent className="space-y-3">
        <div>
          <h2 className="font-medium">API keys</h2>
          <p className="text-muted-foreground text-sm">
            Let your own server send messages. Send the key in the x-api-key header.
          </p>
        </div>

        <form onSubmit={create} className="flex gap-2">
          <Input
            aria-label="Key name"
            placeholder="Key name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Button type="submit" disabled={!name.trim()}>
            Create key
          </Button>
        </form>

        {fresh ? (
          <p className="bg-muted rounded-md p-2 text-sm break-all">
            Copy it now; it will not be shown again: <code>{fresh}</code>
          </p>
        ) : null}
        {error ? <p className="text-destructive text-sm">{error}</p> : null}

        <ul className="divide-y text-sm">
          {(keys.data?.apiKeys ?? []).map((key) => (
            <li key={key.id} className="flex items-center justify-between gap-2 py-2">
              <span>
                {key.name} · <code>{key.prefix}…</code> ·{" "}
                {key.lastUsedAt ? `used ${formatRelative(key.lastUsedAt)}` : "never used"}
              </span>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => run(() => api.del(`/api/settings/api-keys/${key.id}`))}
              >
                Revoke
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
