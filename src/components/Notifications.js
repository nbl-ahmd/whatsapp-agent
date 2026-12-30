"use client";

import Link from "next/link";
import { useState } from "react";
import { Bell } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

const NAMES = { whatsapp: "WhatsApp", instagram: "Instagram" };

/** Things that need someone, worked out from the state of both channels. */
export function attentionItems(channels) {
  if (!channels) return [];
  const items = [];
  const waiting = channels.whatsapp.waitingForPerson + channels.instagram.waitingForPerson;
  if (waiting) {
    items.push({
      id: "waiting",
      text: `${waiting} ${waiting === 1 ? "chat is" : "chats are"} with your team, so the AI is quiet there`,
      href: "/inbox",
    });
  }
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

export function Notifications({ channels, paymentsWaiting = 0 }) {
  const [open, setOpen] = useState(false);
  const items = attentionItems(channels);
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
          {items.length ? <span className="absolute top-1.5 right-1.5 size-2 rounded-full bg-rose-600" /> : null}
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
                </Link>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
