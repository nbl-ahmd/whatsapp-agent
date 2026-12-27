import Link from "next/link";
import { PageMessage } from "@/components/PageMessage";
import { Button } from "@/components/ui/button";

export const metadata = { title: "Page not found" };

export default function NotFound() {
  return (
    <PageMessage
      className="min-h-dvh"
      title="We can't find that page"
      actions={
        <Button asChild>
          <Link href="/dashboard">Go to the dashboard</Link>
        </Button>
      }
    >
      The link may be old, or the address may have a typo.
    </PageMessage>
  );
}
