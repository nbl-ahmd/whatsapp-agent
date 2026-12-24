"use client";

import { useAuth } from "@/components/AuthProvider";
import { ApiKeysCard } from "@/components/settings/ApiKeysCard";

export default function DeveloperSettingsPage() {
  const { isAdmin } = useAuth();
  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">Only owners and admins can manage API keys.</p>;
  }
  return <ApiKeysCard />;
}
