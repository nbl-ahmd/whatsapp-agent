"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { MessageCircle } from "lucide-react";
import { toast } from "sonner";
import { useResource } from "@/lib/useResource";
import { EmptyState, ErrorAlert, LoadingRows } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { FlowsPanel } from "@/components/whatsapp/FlowsPanel";
import { TemplatesPanel } from "@/components/whatsapp/TemplatesPanel";
import { TestSender } from "@/components/whatsapp/TestSender";

/**
 * Pages that act on one number share this: load them, and say so if there are none.
 * Templates and forms live at Meta, so a practice number has none (`realOnly`).
 */
function WithNumbers({ realOnly = false, children }) {
  const { data, error } = useResource("/api/whatsapp/numbers");
  const [picked, setPicked] = useState("");
  if (error && !data) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={3} />;
  const numbers = data.phoneNumbers.filter((number) => !realOnly || number.providerMode !== "simulator");
  if (numbers.length === 0) {
    return (
      <EmptyState
        icon={MessageCircle}
        title={data.phoneNumbers.length ? "Connect a real number first" : "Connect a number first"}
        description={
          data.phoneNumbers.length
            ? "These are kept by Meta, so a practice number has none."
            : "This page works with your WhatsApp number."
        }
        action={
          <Button size="sm" asChild>
            <Link href="/whatsapp/connection">Connect a number</Link>
          </Button>
        }
      />
    );
  }
  return children({ numbers, numberId: picked || numbers[0].id, onNumberChange: setPicked });
}

export function TemplatesView() {
  const router = useRouter();
  return (
    <WithNumbers realOnly>
      {(props) => (
        <TemplatesPanel
          {...props}
          onNotice={(message) => toast.success(message)}
          onUseTemplate={(template) =>
            router.push(
              `/whatsapp/test?${new URLSearchParams({ template: template.name, language: template.language })}`,
            )
          }
        />
      )}
    </WithNumbers>
  );
}

export function FormsView() {
  return (
    <WithNumbers realOnly>
      {(props) => <FlowsPanel {...props} onNotice={(message) => toast.success(message)} />}
    </WithNumbers>
  );
}

export function TestView() {
  return <WithNumbers>{({ numbers }) => <TestSender numbers={numbers} />}</WithNumbers>;
}
