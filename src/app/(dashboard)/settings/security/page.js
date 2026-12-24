"use client";

import { useState } from "react";
import { toast } from "sonner";
import { useAuth } from "@/components/AuthProvider";
import { ErrorAlert, SectionCard } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const BLANK = { currentPassword: "", newPassword: "" };

export default function SecuritySettingsPage() {
  const { changePassword } = useAuth();
  const [passwords, setPasswords] = useState(BLANK);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);

  async function savePassword(event) {
    event.preventDefault();
    setPending(true);
    setError(null);
    try {
      await changePassword(passwords.currentPassword, passwords.newPassword);
      setPasswords(BLANK);
      toast.success("Password changed. Other devices are signed out.");
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  return (
    <>
      <ErrorAlert error={error} />
      <SectionCard title="Your password" description="Use at least 8 characters">
        <form className="space-y-4" onSubmit={savePassword}>
          <div className="space-y-1.5">
            <Label htmlFor="current-password">Current password</Label>
            <Input
              id="current-password"
              type="password"
              autoComplete="current-password"
              value={passwords.currentPassword}
              onChange={(event) =>
                setPasswords({ ...passwords, currentPassword: event.target.value })
              }
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="new-password">New password</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              minLength={8}
              value={passwords.newPassword}
              onChange={(event) =>
                setPasswords({ ...passwords, newPassword: event.target.value })
              }
              required
            />
          </div>
          <div className="flex justify-end">
            <Button type="submit" size="sm" disabled={pending}>
              Change password
            </Button>
          </div>
        </form>
      </SectionCard>
    </>
  );
}
