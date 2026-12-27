"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarCheck } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { personName, plural, titleCase } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { EmptyState, ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";

/** Bookings the AI took, soonest first. Times are shown on the business's clock. */

const TONE = { requested: "amber", confirmed: "green", cancelled: "zinc" };

const VIEWS = [
  { value: "upcoming", label: "Upcoming", empty: "No upcoming bookings" },
  { value: "past", label: "Past", empty: "No past bookings" },
  { value: "cancelled", label: "Cancelled", empty: "Nothing was cancelled" },
];

function when(booking, timeZone) {
  const show = (value, options) => new Date(value).toLocaleString("en-GB", { timeZone, ...options });
  const day = { weekday: "short", day: "numeric", month: "short" };
  if (booking.kind !== "stay") {
    return show(booking.startAt, { ...day, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  }
  return `${show(booking.startAt, day)} to ${show(booking.endAt, day)}`;
}

const money = (amount, currency) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);

export default function BookingsPage() {
  const [view, setView] = useState("upcoming");
  const list = useResource(`/api/bookings?view=${view}`, { refreshMs: 15_000 });
  const [pending, setPending] = useState(null);
  const [error, setError] = useState(null);
  const bookings = list.data?.bookings ?? [];

  async function change(booking, action, done) {
    setPending(booking.id);
    setError(null);
    try {
      const { told } = await api.post(`/api/bookings/${booking.id}/${action}`, {});
      if (told) toast.success(`${done}. The customer was told in their chat.`);
      else toast.warning(`${done}. The customer was not told: WhatsApp needs a message from them in the last 24 hours.`);
      list.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-4">
      <Tabs value={view} onValueChange={setView}>
        <TabsList aria-label="Which bookings">
          {VIEWS.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <ErrorAlert error={error ?? list.error} />

      {list.loading && !list.data ? <LoadingRows rows={4} /> : null}
      {list.data && !bookings.length ? (
        <EmptyState
          icon={CalendarCheck}
          title={VIEWS.find((item) => item.value === view).empty}
          description={
            list.data.enabled
              ? "When a customer books in a chat, it appears here."
              : "Add what customers can book, and the AI will check dates and take bookings in the chat."
          }
          action={
            list.data.enabled ? null : (
              <Button asChild>
                <Link href="/bookings/settings">Set up bookings</Link>
              </Button>
            )
          }
        />
      ) : null}

      {bookings.length ? (
        <SectionCard>
          <ul className="divide-y text-sm">
            {bookings.map((booking) => (
              <li key={booking.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0 flex-1 basis-56">
                  <p className="font-medium">
                    {booking.units > 1 && booking.units !== booking.guests ? `${booking.units} × ` : ""}
                    {booking.serviceName}
                  </p>
                  <p className="text-muted-foreground">
                    {when(booking, list.data.timezone)} · {plural(booking.guests, "guest")} ·{" "}
                    {money(booking.total, booking.currency)}
                  </p>
                  {booking.notes ? <p className="mt-1 break-words">{booking.notes}</p> : null}
                </div>
                <div className="min-w-0 basis-40">
                  <p className="truncate">{booking.guestName || personName(booking.contact)}</p>
                  <p className="font-mono text-xs text-muted-foreground">{booking.reference}</p>
                </div>
                <StatusBadge tone={TONE[booking.status]}>{titleCase(booking.status)}</StatusBadge>
                <div className="flex gap-2">
                  {booking.status === "requested" ? (
                    <Button
                      size="sm"
                      disabled={pending === booking.id}
                      onClick={() => change(booking, "confirm", "Confirmed")}
                    >
                      Confirm
                    </Button>
                  ) : null}
                  {booking.conversationId ? (
                    <Button asChild size="sm" variant="outline">
                      <Link href={`/inbox?chat=${booking.conversationId}`}>Open chat</Link>
                    </Button>
                  ) : null}
                  {view === "upcoming" ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending === booking.id}
                      onClick={() =>
                        window.confirm(`Cancel booking ${booking.reference}? The place becomes free again.`) &&
                        change(booking, "cancel", "Cancelled")
                      }
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        </SectionCard>
      ) : null}
    </div>
  );
}
