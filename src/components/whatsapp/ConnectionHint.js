import Link from "next/link";
import { Unplug } from "lucide-react";
import { EmptyState } from "@/components/ui";
import { Button } from "@/components/ui/button";

/** Shown instead of "nothing yet" when Meta could not be asked, which is a different problem. */
export function ConnectionHint() {
  return (
    <EmptyState
      icon={Unplug}
      title="Meta did not answer for this number"
      description="The connection may have expired. Check it, then come back and refresh."
      action={
        <Button size="sm" asChild>
          <Link href="/whatsapp/connection">Check the connection</Link>
        </Button>
      }
    />
  );
}
