"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { Loader2, MessageCircle } from "lucide-react";
import { useAuth } from "@/components/AuthProvider";
import { loginPath } from "@/lib/returnPath";

/**
 * Holds the signed-in shell until the session is verified. A missing or expired
 * token lands on the sign-in screen, which leads back to the page asked for.
 * Someone who chose to sign out gets the plain sign-in screen.
 */

export default function AuthGate({ children }) {
  const { status, choseSignOut } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (status === "signed-out") router.replace(choseSignOut ? "/login" : loginPath(window.location));
  }, [status, choseSignOut, router]);

  if (status !== "signed-in") {
    return (
      <div className="grid min-h-dvh place-items-center bg-background p-6">
        <div className="flex flex-col items-center gap-4">
          <span className="grid size-11 place-items-center rounded-xl bg-primary text-primary-foreground">
            <MessageCircle className="size-5" />
          </span>
          <div className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            <span role="status">
              {status === "unreachable"
                ? "Can't reach the server. Trying again…"
                : status === "loading"
                  ? "Opening the desk…"
                  : "Returning to sign in…"}
            </span>
          </div>
        </div>
      </div>
    );
  }

  return children;
}
