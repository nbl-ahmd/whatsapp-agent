import { PageHeader } from "@/components/ui";
import { SectionNav } from "@/components/SectionNav";

const TABS = [
  { href: "/whatsapp", label: "Overview" },
  { href: "/whatsapp/replies", label: "Auto-replies" },
  { href: "/whatsapp/templates", label: "Templates" },
  { href: "/whatsapp/forms", label: "Forms" },
  { href: "/whatsapp/ads", label: "Ads" },
  { href: "/whatsapp/test", label: "Try it" },
  { href: "/whatsapp/connection", label: "Connection" },
];

export const metadata = { title: "WhatsApp" };

export default function WhatsAppLayout({ children }) {
  return (
    <div className="space-y-5">
      <PageHeader title="WhatsApp" />
      <SectionNav label="WhatsApp" items={TABS} />
      {children}
    </div>
  );
}
