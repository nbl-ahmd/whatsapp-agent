import Link from "next/link";
import { LEGAL_LINKS } from "@/config/operator";

export function LegalLinks() {
  return (
    <nav aria-label="Legal" className="flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {LEGAL_LINKS.map((link) => (
        <Link key={link.href} href={link.href} className="py-1 hover:text-foreground hover:underline">
          {link.label}
        </Link>
      ))}
    </nav>
  );
}
