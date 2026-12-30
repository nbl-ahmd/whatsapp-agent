import { PageHeader } from "@/components/ui";
import { SectionNav } from "@/components/SectionNav";

const TABS = [
  { href: "/settings", label: "Business" },
  { href: "/settings/billing", label: "Plan and payments" },
  { href: "/settings/team", label: "Team" },
  { href: "/settings/ai", label: "AI provider" },
  { href: "/settings/developers", label: "Developers" },
  { href: "/settings/security", label: "Your password" },
];

export const metadata = { title: "Settings" };

export default function SettingsLayout({ children }) {
  return (
    <div className="space-y-5">
      <PageHeader title="Settings" />
      <SectionNav label="Settings" items={TABS} />
      <div className="max-w-3xl space-y-5">{children}</div>
    </div>
  );
}
