"use client";

import { useAuth } from "@/components/AuthProvider";
import { SectionNav } from "@/components/SectionNav";
import { EmptyState, PageHeader } from "@/components/ui";

const TABS = [
  { href: "/admin", label: "Clients" },
  { href: "/admin/plans", label: "Plans and setup" },
];

export default function AdminLayout({ children }) {
  const { user } = useAuth();
  if (!user?.isOperator) return <EmptyState title="Page not found" description="Check the address and try again." />;
  return (
    <div className="space-y-5">
      <PageHeader title="Admin" description="Every business that uses this service." />
      <SectionNav label="Admin" items={TABS} />
      {children}
    </div>
  );
}
