"use client";

import { usePathname } from "next/navigation";
import { useState } from "react";
import { MailCheck } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/components/AuthProvider";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";

/** A reminder, not a lock: everything works without confirming, so it stays off working pages. */
export function VerifyEmailNotice() {
  const { user } = useAuth();
  const pathname = usePathname();
  const [pending, setPending] = useState(false);
  if (!user?.needsEmailVerification || !/^\/(dashboard|settings)/.test(pathname)) return null;

  async function send() {
    setPending(true);
    try {
      const { alreadyVerified } = await api.post("/api/auth/verify-email/send");
      toast.success(alreadyVerified ? "Your email is already confirmed" : `Link sent to ${user.email}`);
    } catch (caught) {
      toast.error(caught.message);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border bg-card px-3 py-2 text-sm">
      <MailCheck className="size-4 shrink-0 text-primary" />
      <p className="min-w-48 flex-1">
        Confirm <span className="font-medium break-all">{user.email}</span>, so you can reset your password if you
        need to.
      </p>
      <Button size="sm" variant="outline" onClick={send} disabled={pending}>
        Send the link
      </Button>
    </div>
  );
}
