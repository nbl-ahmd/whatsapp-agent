import { PageHeader } from "@/components/ui";
import { SectionNav } from "@/components/SectionNav";

const TABS = [
  { href: "/whatsapp", label: "Overview" },
  { href: "/whatsapp/replies", label: "Auto-replies" },
  { href: "/whatsapp/templates", label: "Templates" },
  { href: "/whatsapp/forms", label: "Forms" },
  { href: "/whatsapp/test", label: "Try it" },
  { href: "/whatsapp/connection", label: "Connection" },
];

export default function WhatsAppLayout({ children }) {
  return (
    <div className="space-y-5">
      <PageHeader title="WhatsApp" />
      <SectionNav label="WhatsApp" items={TABS} />
      {children}
    </div>
  );
}
