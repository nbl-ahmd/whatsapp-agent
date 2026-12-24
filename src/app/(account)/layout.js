import { MessageCircle } from "lucide-react";
import { LegalLinks } from "@/components/LegalLinks";
import { Card, CardContent } from "@/components/ui/card";

/** Small signed-out pages reached from an email or the sign-in screen. */
export default function AccountLayout({ children }) {
  return (
    <main className="grid min-h-dvh place-content-center justify-items-center gap-5 bg-background p-6">
      <Card className="w-full max-w-sm py-6 sm:w-96">
        <CardContent className="space-y-5">
          <div className="flex items-center gap-2.5">
            <span className="grid size-8 place-items-center rounded-lg bg-primary text-primary-foreground">
              <MessageCircle className="size-4" />
            </span>
            <span className="text-sm font-semibold">WhatsApp Agent</span>
          </div>
          {children}
        </CardContent>
      </Card>
      <LegalLinks />
    </main>
  );
}
