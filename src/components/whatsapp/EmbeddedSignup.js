"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { loadMeta, openSignup } from "@/lib/facebookSignup";
import { ErrorAlert, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";

/** Connect a number in Meta's own window: no developer account and no keys. */
export function EmbeddedSignup({ setup, again = false, disabled, onConnected }) {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const { appId, graphApiVersion } = setup;

  useEffect(() => {
    let active = true;
    loadMeta({ appId, graphApiVersion }).then(
      () => active && setReady(true),
      (caught) => active && setError(caught),
    );
    return () => {
      active = false;
    };
  }, [appId, graphApiVersion]);

  async function connect() {
    setBusy(true);
    setError(null);
    try {
      const answer = await openSignup(setup);
      if (!answer) return;
      const { phoneNumber, subscribed, needsActivation } = await api.post("/api/whatsapp/meta/embedded-signup", answer);
      toast.success(`${phoneNumber.displayPhoneNumber} connected`);
      if (needsActivation) toast.info("One more step: choose a PIN below to activate the number.");
      if (!subscribed) toast.warning('Meta did not switch on incoming messages. Press "Turn on incoming messages".');
      onConnected();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SectionCard
      title={again ? "Add or reconnect a number" : "Connect your WhatsApp number"}
      description="Sign in with Facebook in Meta's window, choose your business and confirm your number with a code."
    >
      <ErrorAlert error={error} />
      <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
        {setup.coexistence ? (
          <li>
            You can keep using the WhatsApp Business app. When you answer someone there, the AI leaves that chat to you.
          </li>
        ) : (
          <li>Use a number that is not in the WhatsApp or WhatsApp Business app.</li>
        )}
        <li>Afterwards, add a payment method in WhatsApp Manager. Meta charges you directly for messages.</li>
      </ul>
      <Button className="self-start" disabled={disabled || busy || !ready} onClick={connect}>
        {busy ? <Loader2 className="animate-spin" /> : null}
        Connect with Meta
      </Button>
    </SectionCard>
  );
}
