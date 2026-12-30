"use client";

import { useAuth } from "@/components/AuthProvider";
import { usePaymentsWaiting } from "@/lib/usePaymentsWaiting";
import { SectionNav } from "@/components/SectionNav";
import { EmptyState, PageHeader } from "@/components/ui";

export default function AdminLayout({ children }) {
  const { user } = useAuth();
  const waiting = usePaymentsWaiting();
  if (!user?.isOperator) return <EmptyState title="Page not found" description="Check the address and try again." />;
  return (
    <div className="space-y-5">
      <PageHeader title="Admin" description="Every business that uses this service." />
      <SectionNav label="Admin" items={[
          { href: "/admin", label: "Clients" },
          { href: "/admin/payments", label: waiting ? `Payments to check (${waiting})` : "Payments to check" },
          { href: "/admin/plans", label: "Plans and setup" },
        ]} />
      {children}
    </div>
  );
}
