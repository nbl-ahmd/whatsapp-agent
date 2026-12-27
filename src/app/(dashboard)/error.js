"use client";

import { useEffect } from "react";
import { PageMessage } from "@/components/PageMessage";
import { Button } from "@/components/ui/button";
import { OPERATOR } from "@/config/operator";

/** One broken page must not take the menu with it: this renders inside the shell. */
export default function DashboardError({ error, retry }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <PageMessage
      title="This page stopped working"
      actions={
        <>
          <Button onClick={() => retry()}>Try again</Button>
          <Button variant="outline" asChild>
            <a href={`mailto:${OPERATOR.email}?subject=${encodeURIComponent("A page stopped working")}`}>Email support</a>
          </Button>
        </>
      }
    >
      Your chats and settings are safe, and the AI keeps answering. If this happens again, tell us what you were doing.
    </PageMessage>
  );
}
