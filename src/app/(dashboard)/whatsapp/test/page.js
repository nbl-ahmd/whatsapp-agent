import { Suspense } from "react";
import { TestView } from "@/components/whatsapp/NumberPages";

export default function WhatsAppTestPage() {
  return (
    <Suspense>
      <TestView />
    </Suspense>
  );
}
