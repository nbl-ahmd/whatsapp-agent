"use client";

import { useEffect } from "react";
import "./globals.css";
import { PageMessage } from "@/components/PageMessage";
import { Button } from "@/components/ui/button";

/** Last resort, for a failure in the root layout itself, so it brings its own document. */
export default function GlobalError({ error, retry }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <html lang="en">
      <body>
        <title>Something went wrong — WhatsApp Agent</title>
        <PageMessage
          className="min-h-dvh"
          title="The app stopped working"
          actions={<Button onClick={() => retry()}>Try again</Button>}
        >
          Your chats and settings are safe, and the AI keeps answering.
        </PageMessage>
      </body>
    </html>
  );
}
