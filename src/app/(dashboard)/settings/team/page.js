"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { EmptyState, ErrorAlert, PersonAvatar, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const ROLES = { OWNER: "Owner", ADMIN: "Admin", AGENT: "Agent", VIEWER: "Viewer" };
const BLANK = { name: "", email: "", password: "", role: "AGENT" };

export default function TeamSettingsPage() {
  const { user, isAdmin } = useAuth();
  const team = useResource("/api/organizations/users");
  const [member, setMember] = useState(BLANK);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  const members = team.data?.members ?? [];

  async function run(task, message) {
    setPending(true);
    setError(null);
    try {
      await task();
      if (message) toast.success(message);
      team.reload();
    } catch (caught) {
      setError(caught);
    } finally {
      setPending(false);
    }
  }

  const addMember = (event) => {
    event.preventDefault();
    run(async () => {
      await api.post("/api/organizations/users", member);
      setMember(BLANK);
    }, "Team member added");
  };

  const updateMember = (id, patch) =>
    run(() => api.patch(`/api/organizations/users/${id}`, patch), "Saved");

  return (
    <>
      <ErrorAlert error={error ?? team.error} />
      <SectionCard
        title="Team"
        description={`${members.length} ${members.length === 1 ? "person" : "people"}`}
        contentClassName="px-0"
      >
        {team.loading && members.length === 0 ? (
          <div className="space-y-3 px-4">
            <Skeleton className="h-12 w-full" />
            <Skeleton className="h-12 w-full" />
          </div>
        ) : members.length === 0 ? (
          <div className="px-4">
            <EmptyState title="No team members" />
          </div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Chats</TableHead>
                <TableHead className="hidden text-right sm:table-cell">Last login</TableHead>
                <TableHead>
                  <span className="sr-only">Access</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell>
                    <div className="flex items-center gap-2.5">
                      <PersonAvatar name={entry.name} className="size-8 max-sm:hidden" />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{entry.name}</p>
                        <p className="truncate text-xs text-muted-foreground">{entry.email}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell>
                    {isAdmin && entry.id !== user?.id ? (
                      <Select
                        value={entry.role}
                        onValueChange={(value) => updateMember(entry.id, { role: value })}
                      >
                        <SelectTrigger size="sm" className="w-24 sm:w-[110px]" aria-label={`Role for ${entry.name}`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {Object.entries(ROLES).map(([role, label]) => (
                            <SelectItem key={role} value={role}>
                              {label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : (
                      <StatusBadge tone="zinc">{ROLES[entry.role] ?? entry.role}</StatusBadge>
                    )}
                  </TableCell>
                  <TableCell className="hidden text-right tabular-nums sm:table-cell">
                    {entry._count?.conversations ?? 0}
                  </TableCell>
                  <TableCell className="hidden text-right text-xs text-muted-foreground sm:table-cell">
                    {entry.lastLoginAt ? formatRelative(entry.lastLoginAt) : "never"}
                  </TableCell>
                  <TableCell className="text-right">
                    {isAdmin && entry.id !== user?.id ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={pending}
                        onClick={() => {
                          if (
                            entry.isActive &&
                            !window.confirm(`Disable ${entry.name}? They are signed out and cannot come back until you enable them.`)
                          )
                            return;
                          updateMember(entry.id, { isActive: !entry.isActive });
                        }}
                      >
                        {entry.isActive ? "Disable" : "Enable"}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </SectionCard>

      {isAdmin ? (
        <SectionCard title="Add a team member" description="They sign in with the temporary password">
          <form className="space-y-4" onSubmit={addMember}>
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="member-name">Name</Label>
                <Input
                  id="member-name"
                  value={member.name}
                  onChange={(event) => setMember({ ...member, name: event.target.value })}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="member-role">Role</Label>
                <Select
                  value={member.role}
                  onValueChange={(value) => setMember({ ...member, role: value })}
                >
                  <SelectTrigger id="member-role" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(ROLES).map(([role, label]) => (
                      <SelectItem key={role} value={role}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="member-email">Email</Label>
              <Input
                id="member-email"
                type="email"
                value={member.email}
                onChange={(event) => setMember({ ...member, email: event.target.value })}
                required
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="member-password">Temporary password</Label>
              <Input
                id="member-password"
                type="password"
                minLength={8}
                value={member.password}
                onChange={(event) => setMember({ ...member, password: event.target.value })}
                required
              />
              <p className="text-xs text-muted-foreground">
                Send it to them privately. They can change it under Settings, Your password.
              </p>
            </div>
            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={pending}>
                <Plus />
                Add member
              </Button>
            </div>
          </form>
        </SectionCard>
      ) : null}
    </>
  );
}
