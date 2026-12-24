import Link from "next/link";
import { MessageCircle } from "lucide-react";
import { LegalLinks } from "@/components/LegalLinks";
import { OPERATOR } from "@/config/operator";

/** Public pages: no sign-in, readable text, nothing else. */
export default function LegalLayout({ children }) {
  return (
    <div className="min-h-dvh bg-background">
      <header className="border-b">
        <div className="mx-auto flex max-w-2xl items-center px-5 py-4">
          <Link href="/login" className="flex items-center gap-2.5 text-sm font-semibold">
            <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
              <MessageCircle className="size-4" />
            </span>
            {OPERATOR.product}
          </Link>
        </div>
      </header>
      <main className="mx-auto max-w-2xl px-5 py-10 text-[15px] leading-relaxed [&_a]:text-primary [&_a]:underline [&_h1]:text-3xl [&_h1]:font-semibold [&_h1]:tracking-tight [&_h2]:mt-9 [&_h2]:text-lg [&_h2]:font-semibold [&_li]:mt-1.5 [&_ol]:mt-3 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5">
        {children}
      </main>
      <footer className="border-t py-6">
        <LegalLinks />
      </footer>
    </div>
  );
}
