"use client";

import Link from "next/link";
import { useState } from "react";
import { Search, Users } from "lucide-react";
import { ACCOUNT_TYPE_NAMES } from "@/config/accountTypes";
import { PAYMENT_STATES, PLAN_NAMES } from "@/config/plans";
import { formatPaidUntil, formatRelative } from "@/lib/format";
import { formatCost, formatMoney } from "@/lib/money";
import { useResource } from "@/lib/useResource";
import { EmptyState, ErrorAlert, LoadingRows, StatusBadge } from "@/components/ui";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

const FILTERS = {
  all: { label: "All", test: () => true },
  waiting: { label: "Waiting for approval", test: (client) => client.request },
  check: { label: "Payment to check", test: (client) => client.toCheck > 0 },
  payment: { label: "Payment due", test: (client) => ["unpaid", "due_soon", "overdue"].includes(client.payment) },
  credits: { label: "Out of credits", test: (client) => client.creditsLeft === 0 },
};

function Fact({ label, children }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{children}</dd>
    </div>
  );
}

export default function ClientsPage() {
  const { data, error } = useResource("/api/operator/clients");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("all");

  if (error) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={6} />;

  const { clients, totals, currency } = data;
  const needle = search.trim().toLowerCase();
  const shown = clients.filter(
    (client) =>
      FILTERS[filter].test(client) &&
      `${client.name} ${client.slug} ${client.owner?.email ?? ""}`.toLowerCase().includes(needle),
  );

  return (
    <>
      <dl className="flex flex-wrap gap-x-10 gap-y-4">
        <Fact label="Businesses">{clients.length}</Fact>
        <Fact label="Received this month">
          {totals.received.length
            ? totals.received.map((row) => formatMoney(row.amount, row.currency)).join(" + ")
            : formatMoney(0, currency)}
        </Fact>
        <Fact label="Our AI cost this month, estimated">
          {formatCost(totals.cost)}
          {totals.unpriced ? <span className="text-sm font-normal text-muted-foreground"> + unknown</span> : null}
        </Fact>
      </dl>

      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2" role="group" aria-label="Show">
          {Object.entries(FILTERS).map(([key, { label, test }]) => (
            <button
              key={key}
              type="button"
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
              className="min-h-8 rounded-full border px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground aria-pressed:border-primary aria-pressed:bg-primary/10 aria-pressed:text-foreground"
            >
              {label} <span className="tabular-nums">{clients.filter(test).length}</span>
            </button>
          ))}
        </div>
        <div className="relative lg:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name or email"
            aria-label="Search businesses"
            className="pl-8"
          />
        </div>
      </div>

      {shown.length === 0 ? (
        <EmptyState icon={Users} title="No businesses here" description="Try another filter or search." />
      ) : (
        <Card className="gap-0 overflow-hidden py-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead>Business</TableHead>
                <TableHead className="max-md:hidden">Plan</TableHead>
                <TableHead>Payment</TableHead>
                <TableHead className="text-right max-lg:hidden">Credits left</TableHead>
                <TableHead className="text-right max-lg:hidden">Messages</TableHead>
                <TableHead className="text-right max-lg:hidden">AI cost</TableHead>
                <TableHead className="text-right max-xl:hidden">Last customer message</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {shown.map((client) => (
                <TableRow key={client.id} className="relative">
                  <TableCell className="max-w-0 min-w-44 whitespace-normal md:w-1/3">
                    <Link
                      href={`/admin/clients/${client.id}`}
                      className="block truncate font-medium after:absolute after:inset-0 hover:underline"
                    >
                      {client.name}
                    </Link>
                    <p className="truncate text-xs text-muted-foreground">{client.owner?.email ?? "No login"}</p>
                    <p className="mt-1 flex flex-wrap gap-1 empty:hidden">
                      {client.request ? (
                        <StatusBadge tone="amber">Asked for {ACCOUNT_TYPE_NAMES[client.request]}</StatusBadge>
                      ) : null}
                      {client.toCheck ? <StatusBadge tone="amber">Says they paid</StatusBadge> : null}
                      {client.paused ? <StatusBadge tone="red">Paused</StatusBadge> : null}
                      {client.aiOff ? <StatusBadge tone="amber">AI off</StatusBadge> : null}
                      {client.connected ? null : <StatusBadge>No number yet</StatusBadge>}
                    </p>
                  </TableCell>
                  <TableCell className="max-md:hidden">
                    {PLAN_NAMES[client.plan]}
                    <p className="text-xs text-muted-foreground">{ACCOUNT_TYPE_NAMES[client.accountType]}</p>
                  </TableCell>
                  <TableCell>
                    <StatusBadge tone={PAYMENT_STATES[client.payment].tone}>{PAYMENT_STATES[client.payment].label}</StatusBadge>
                    {client.paidUntil ? (
                      <p className="mt-1 text-xs text-muted-foreground">until {formatPaidUntil(client.paidUntil)}</p>
                    ) : null}
                  </TableCell>
                  <TableCell className="text-right tabular-nums max-lg:hidden">
                    {client.creditsLeft?.toLocaleString() ?? (client.accountType === "byok" ? "Own key" : "No limit")}
                  </TableCell>
                  <TableCell className="text-right tabular-nums max-lg:hidden">{client.messages.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums max-lg:hidden">
                    {client.accountType === "byok" ? "—" : formatCost(client.cost)}
                  </TableCell>
                  <TableCell className="text-right text-muted-foreground max-xl:hidden">
                    {client.lastMessageAt ? formatRelative(client.lastMessageAt) : "never"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
    </>
  );
}
