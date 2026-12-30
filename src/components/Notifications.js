"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { turnOnPush, usePush } from "@/lib/push";
import { chatLink } from "@/lib/useWaiting";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const NAMES = { whatsapp: "WhatsApp", instagram: "Instagram" };

/** Things that need someone, worked out from the state of both channels. */
export function attentionItems(channels) {
  if (!channels) return [];
  const items = [];
  for (const [channel, name] of Object.entries(NAMES)) {
    const { accounts, connected, switches } = channels[channel];
    if (accounts.some((account) => ["reconnect_required", "FLAGGED"].includes(account.status))) {
      items.push({ id: channel, text: `${name} needs to be connected again`, href: `/${channel}/connection` });
    }
    if (connected && switches.ai && !channels.ai.ready) {
      items.push({ id: `${channel}-ai`, text: `AI replies are on for ${name}, but ${channels.ai.waiting ? "we still have to switch on the AI" : "there is no AI key"}`, href: "/settings/ai" });
    }
  }
  const { credits, switchedOff } = channels.ai;
  if (credits?.left === 0) {
    items.push({ id: "credits", text: "Your AI credits are used up, so new chats go to your team", href: "/settings/billing" });
  } else if (credits?.low) {
    items.push({ id: "credits", text: `Only ${credits.left} AI credits left`, href: "/settings/billing" });
  }
  if (switchedOff) items.push({ id: "switched-off", text: "AI replies are switched off for your account. Contact us", href: "/settings/billing" });
  return items;
}

const SHOWN = 5;

/** Until this device gets notifications. Where it cannot, Settings says why. */
function DeviceAlerts({ onDone }) {
  const { support, on } = usePush();
  if (on || support !== "ready") return null;
  return (
    <button
      type="button"
      onClick={() =>
        turnOnPush()
          .then(() => {
            toast.success("Notifications are on for this device");
            onDone();
          })
          .catch((error) => toast.error(error.message))
      }
      className="mt-1 block w-full rounded-md border-t px-2.5 py-2 text-left text-sm font-medium text-primary hover:bg-muted"
    >
      Also notify me when the app is closed
    </button>
  );
}

export function Notifications({ channels, waiting, paymentsWaiting = 0 }) {
  const [open, setOpen] = useState(false);
  const items = [
    ...waiting.chats.slice(0, SHOWN).map((chat) => ({
      id: chat.id,
      text: `${chat.name} needs you`,
      detail: chat.reason ?? chat.preview,
      href: chatLink(chat),
    })),
    ...(waiting.total > SHOWN
      ? [{ id: "more-waiting", text: `${waiting.total - SHOWN} more waiting for a person`, href: "/inbox" }]
      : []),
    ...attentionItems(channels),
  ];
  if (paymentsWaiting) {
    items.unshift({
      id: "payments",
      text: `${paymentsWaiting} ${paymentsWaiting === 1 ? "payment" : "payments"} from clients to check`,
      href: "/admin/payments",
    });
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative"
          aria-label={items.length ? `Notifications, ${items.length} need attention` : "Notifications"}
        >
          <Bell />
          {waiting.total ? (
            <span className="absolute -top-0.5 -right-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-rose-600 px-1 text-[10px] font-semibold text-white">
              {waiting.total > 9 ? "9+" : waiting.total}
            </span>
          ) : items.length ? (
            <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-rose-600" />
          ) : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-1.5">
        {items.length === 0 ? (
          <p className="px-2.5 py-3 text-sm text-muted-foreground">Nothing needs you right now.</p>
        ) : (
          <ul>
            {items.map((item) => (
              <li key={item.id}>
                <Link
                  href={item.href}
                  onClick={() => setOpen(false)}
                  className="block rounded-md px-2.5 py-2 text-sm hover:bg-muted"
                >
                  {item.text}
                  {item.detail ? <span className="block truncate text-muted-foreground">{item.detail}</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        )}
        <DeviceAlerts onDone={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  );
}
