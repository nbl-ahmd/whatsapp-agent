import Link from "next/link";
import { Unplug } from "lucide-react";
import { EmptyState, ErrorAlert } from "@/components/ui";
import { Button } from "@/components/ui/button";

/** Shown instead of "nothing yet" when Meta could not be asked, which is a different problem. */
export function ConnectionHint({ error }) {
  // Our own server was unreachable, so the Meta connection is not in question.
  if (!error.status) return <ErrorAlert error={error} />;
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
