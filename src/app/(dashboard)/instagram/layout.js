import { PageHeader } from "@/components/ui";
import { SectionNav } from "@/components/SectionNav";

const TABS = [
  { href: "/instagram", label: "Overview" },
  { href: "/instagram/replies", label: "DM auto-replies" },
  { href: "/instagram/comments", label: "Comment to DM" },
  { href: "/instagram/posts", label: "Posts & insights" },
  { href: "/instagram/connection", label: "Connection" },
];

export const metadata = { title: "Instagram" };

export default function InstagramLayout({ children }) {
  return (
    <div className="space-y-5">
      <PageHeader title="Instagram" />
      <SectionNav label="Instagram" items={TABS} />
      {children}
    </div>
  );
}
