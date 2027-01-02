"use client";

import { useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { EmptyState, ErrorAlert, LoadingRows, SectionCard } from "@/components/ui";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";

export default function WhatsAppAdsPage() {
  const { isAdmin } = useAuth();
  const { data, error, reload } = useResource("/api/whatsapp/ads");
  const [pending, setPending] = useState(false);
  if (error && !data) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={3} />;

  async function share(account, on) {
    setPending(true);
    try {
      await api.patch("/api/whatsapp/ads/sharing", { accountId: account.id, share: on });
      toast.success(on ? "Results are shared with Meta from now on" : "Results are no longer shared");
      await reload();
    } catch (caught) {
      toast.error(caught.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-5">
      <SectionCard title="Ads that opened a chat" description="The last 30 days. Forms and bookings count for 7 days after someone tapped the ad.">
        {data.ads.length === 0 ? (
          <EmptyState
            title="Nobody came from an ad yet"
            description="Run a Facebook or Instagram ad with a WhatsApp button, and the chats it brings are counted here."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-2 pr-4 font-medium">Ad</th>
                  <th className="py-2 pr-4 text-right font-medium">People</th>
                  <th className="py-2 pr-4 text-right font-medium">Forms</th>
                  <th className="py-2 text-right font-medium">Bookings</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {data.ads.map((ad) => (
                  <tr key={ad.id}>
                    <td className="py-2.5 pr-4">
                      <p className="font-medium break-words">{ad.headline || `Ad ${ad.id}`}</p>
                      {ad.failed ? <p className="text-muted-foreground">{ad.failed} could not be shared with Meta</p> : null}
                    </td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">{ad.people}</td>
                    <td className="py-2.5 pr-4 text-right tabular-nums">{ad.forms}</td>
                    <td className="py-2.5 text-right tabular-nums">{ad.bookings}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </SectionCard>

      {isAdmin && data.accounts.length ? (
        <SectionCard
          title="Share results with Meta"
          description="Meta can then show your ads to people more likely to book. It is told that someone who tapped an ad sent a form or booked, not what they wrote. Say so in your privacy notice before you switch this on."
        >
          <ul className="space-y-3 text-sm">
            {data.accounts.map((account) => (
              <li key={account.id} className="flex items-center justify-between gap-4">
                <Label htmlFor={`share-${account.id}`}>{account.name}</Label>
                <Switch
                  id={`share-${account.id}`}
                  checked={account.sharing}
                  disabled={pending}
                  onCheckedChange={(on) => share(account, on)}
                />
              </li>
            ))}
          </ul>
        </SectionCard>
      ) : null}
    </div>
  );
}
