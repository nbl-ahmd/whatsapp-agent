"use client";

import { useEffect } from "react";
import { useAuth } from "@/components/AuthProvider";
import { useResource } from "@/lib/useResource";

const CHANGED = "payments-waiting-changed";

export const paymentsWaitingChanged = () => window.dispatchEvent(new Event(CHANGED));

/** How many reported payments wait for the people who run the service. 0 for everyone else. */
export function usePaymentsWaiting() {
  const { user } = useAuth();
  const { data, reload } = useResource("/api/operator/payment-requests/count", {
    enabled: Boolean(user?.isOperator),
    refreshMs: 60_000,
  });
  useEffect(() => {
    window.addEventListener(CHANGED, reload);
    return () => window.removeEventListener(CHANGED, reload);
  }, [reload]);
  return data?.waiting ?? 0;
}
