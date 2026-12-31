"use client";

import { useState } from "react";
import { BellRing, Download, Share, SquarePlus } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { installApp, isApplePhone, turnOffPush, turnOnPush, usePush } from "@/lib/push";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

const WHY_NOT = {
  blocked: "Notifications are blocked for this site. Allow them in your browser's settings, then reload.",
  "install-first": "On an iPhone or iPad, add the app to your home screen first. Then open it from there and switch this on.",
  none: "This browser does not support notifications. Try Chrome, Edge or Safari.",
};

export function NotificationSwitch() {
  const { support, on } = usePush();
  const [busy, setBusy] = useState(false);

  async function flip(next) {
    setBusy(true);
    try {
      if (next) {
        await turnOnPush();
        const { delivered } = await api.post("/api/push/test", {});
        if (!delivered) throw new Error("It is on, but the test notification did not go out. Switch it off and on again.");
      } else {
        await turnOffPush();
      }
      toast.success(next ? "Notifications are on for this device" : "Notifications are off for this device");
    } catch (error) {
      toast.error(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex items-center gap-4">
      <BellRing className="size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <Label htmlFor="device-alerts">Notifications on this device</Label>
        <p id="device-alerts-hint" className="mt-1 text-sm text-muted-foreground">
          {WHY_NOT[support] ?? "Hear when a customer needs a person, even when the app is closed."}
        </p>
      </div>
      <Switch
        id="device-alerts"
        aria-describedby="device-alerts-hint"
        checked={on}
        disabled={busy || (support !== "ready" && !on)}
        onCheckedChange={flip}
      />
    </div>
  );
}

/** Nothing once installed, or where the browser cannot install apps. */
export function InstallApp() {
  const { canInstall, installed, support } = usePush();
  const apple = support !== "checking" && isApplePhone();
  if (installed || (!canInstall && !apple)) return null;
  return (
    <div className="flex items-start gap-4">
      <Download className="mt-0.5 size-5 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">Install the app</p>
        {canInstall ? (
          <p className="mt-1 text-sm text-muted-foreground">Open it from your home screen, like any other app.</p>
        ) : (
          <ol className="mt-1 space-y-1 text-sm text-muted-foreground">
            <li>
              1. Open this page in Safari and tap <Share className="inline size-4 align-text-bottom" aria-hidden /> Share.
            </li>
            <li>
              2. Tap <SquarePlus className="inline size-4 align-text-bottom" aria-hidden /> Add to Home Screen.
            </li>
            <li>3. Open the app from there and sign in once.</li>
          </ol>
        )}
      </div>
      {canInstall ? (
        <Button size="sm" onClick={installApp}>
          Install
        </Button>
      ) : null}
    </div>
  );
}
