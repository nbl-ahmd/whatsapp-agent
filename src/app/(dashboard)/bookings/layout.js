import { PageHeader } from "@/components/ui";
import { SectionNav } from "@/components/SectionNav";

const TABS = [
  { href: "/bookings", label: "Bookings" },
  { href: "/bookings/settings", label: "What can be booked" },
];

export const metadata = { title: "Bookings" };

export default function BookingsLayout({ children }) {
  return (
    <div className="space-y-5">
      <PageHeader title="Bookings" />
      <SectionNav label="Bookings" items={TABS} />
      {children}
    </div>
  );
}
