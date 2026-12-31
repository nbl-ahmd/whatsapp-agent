"use client";

import Link from "next/link";
import { useState } from "react";
import { CircleCheck } from "lucide-react";
import { toast } from "sonner";
import { METHOD_NAMES, PLAN_NAMES } from "@/config/plans";
import { api } from "@/lib/api";
import { creditsFor, suggestUntil } from "@/lib/billing";
import { formatDate, formatPaidUntil, formatRelative } from "@/lib/format";
import { formatMoney, fromMinor, toMinor } from "@/lib/money";
import { paymentsWaitingChanged } from "@/lib/usePaymentsWaiting";
import { useResource } from "@/lib/useResource";
import { Choice, Field } from "@/components/admin/fields";
import { EmptyState, ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const what = (request) =>
  request.kind === "plan"
    ? `${PLAN_NAMES[request.plan]} plan, ${request.months} ${request.months === 1 ? "month" : "months"}`
    : `${request.credits.toLocaleString()} AI credits`;

function Waiting({ request, onDone }) {
  const [amount, setAmount] = useState(fromMinor(request.amount, request.currency));
  const [credits, setCredits] = useState(String(request.credits ?? ""));
  const [plan, setPlan] = useState(request.plan);
  const [chosenUntil, setPaidUntil] = useState(null);
  const suggested = suggestUntil({ plan, currentPlan: request.clientPlan, paidUntil: request.paidUntil, months: request.months ?? 1 });
  const paidUntil = chosenUntil ?? suggested;
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const id = (name) => `${name}-${request.id}`;

  async function decide(action, body, message) {
    setBusy(true);
    setError(null);
    try {
      const result = await api.post(`/api/operator/payment-requests/${request.id}/${action}`, body);
      toast.success(message);
      paymentsWaitingChanged();
      onDone(result);
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }

  return (
    <SectionCard
      title={
        <Link href={`/admin/clients/${request.organizationId}`} className="hover:underline">
          {request.client}
        </Link>
      }
      description={`Says they paid ${formatMoney(request.amount, request.currency)} for ${what(request)}`}
      action={<span className="text-sm text-muted-foreground">{formatRelative(request.createdAt)}</span>}
    >
      <div className="space-y-4">
        <ErrorAlert error={error} />
        <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
          {[
            ["Look for this reference", request.reference ?? "None given"],
            ["Paid by", METHOD_NAMES[request.method]],
            ["Sent by", request.requestedBy],
          ].map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-0.5 font-medium break-words select-all">{value}</dd>
            </div>
          ))}
        </dl>
        {request.seenBefore ? (
          <p className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm" role="alert">
            This reference is also on another payment. Make sure the money arrived twice.
          </p>
        ) : null}
        {request.kind === "credits" && request.ownKey ? (
          <p className="text-sm">This client now uses its own AI key, so credits do nothing for it.</p>
        ) : null}

        {rejecting ? (
          <form
            className="space-y-3 border-t pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              decide("reject", { reason }, "Rejected");
            }}
          >
            <Field id={id("reason")} label="Why? The client sees this.">
              <Input
                id={id("reason")}
                required
                autoFocus
                maxLength={300}
                placeholder="We could not find this payment. Please check the reference."
                value={reason}
                onChange={(event) => setReason(event.target.value)}
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" onClick={() => setRejecting(false)}>
                Back
              </Button>
              <Button type="submit" variant="destructive" size="sm" disabled={busy}>
                Reject payment
              </Button>
            </div>
          </form>
        ) : (
          <form
            className="space-y-4 border-t pt-4"
            onSubmit={(event) => {
              event.preventDefault();
              decide(
                "approve",
                {
                  amount: toMinor(amount, request.currency),
                  ...(request.kind === "plan" ? { plan, paidUntil, currentPaidUntil: request.paidUntil } : { credits: Number(credits) }),
                },
                `Approved for ${request.client}`,
              );
            }}
          >
            <div className="grid gap-4 sm:grid-cols-3">
              <Field id={id("amount")} label={`Received (${request.currency})`}>
                <Input
                  id={id("amount")}
                  required
                  inputMode="decimal"
                  pattern="[0-9,]+([.][0-9]{1,2})?"
                  title="An amount, such as 1999"
                  value={amount}
                  onChange={(event) => {
                    setAmount(event.target.value);
                    if (request.creditPrice) setCredits(String(creditsFor(toMinor(event.target.value, request.currency), request.creditPrice) || ""));
                  }}
                />
              </Field>
              {request.kind === "plan" ? (
                <>
                  <Field id={id("plan")} label="Plan">
                    <Choice id={id("plan")} value={plan} onChange={setPlan} options={PLAN_NAMES} />
                  </Field>
                  <Field id={id("until")} label="Paid until" hint={request.paidUntil ? `Now ${PLAN_NAMES[request.clientPlan]} until ${formatPaidUntil(request.paidUntil)}` : undefined}>
                    <Input id={id("until")} type="date" required value={paidUntil} onChange={(event) => setPaidUntil(event.target.value)} />
                  </Field>
                </>
              ) : (
                <Field id={id("credits")} label="Credits to add" hint={`${formatMoney(request.creditPrice, request.currency)} each`}>
                  <Input id={id("credits")} type="number" min={1} required value={credits} onChange={(event) => setCredits(event.target.value)} />
                </Field>
              )}
            </div>
            {request.kind === "plan" && !suggested ? (
              <p className="text-sm">
                They still have paid time on {PLAN_NAMES[request.clientPlan]}, at another price. Choose the new end date yourself. A
                price you agreed for the old plan ends.
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={() => setRejecting(true)}>
                Reject
              </Button>
              <Button type="submit" size="sm" disabled={busy}>
                Money arrived, approve
              </Button>
            </div>
          </form>
        )}
      </div>
    </SectionCard>
  );
}

export default function PaymentsPage() {
  const { data: loaded, error } = useResource("/api/operator/payment-requests");
  const [changed, setChanged] = useState(null);
  const data = changed ?? loaded;
  if (error) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={4} />;

  return (
    <div className="max-w-4xl space-y-5">
      <p className="text-sm text-muted-foreground">
        Clients who say they have paid. Look in your bank or UPI app first. Nothing changes for them until you approve.
      </p>
      {data.waiting.length ? (
        data.waiting.map((request) => <Waiting key={`${request.id}-${request.clientPlan}-${request.paidUntil}`} request={request} onDone={setChanged} />)
      ) : (
        <EmptyState icon={CircleCheck} title="Nothing to check" description="Payments that clients report show up here." />
      )}
      {data.decided.length ? (
        <SectionCard title="Decided lately">
          <ul className="divide-y text-sm">
            {data.decided.map((request) => (
              <li key={request.id} className="flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p className="break-words">
                    <Link href={`/admin/clients/${request.organizationId}`} className="font-medium hover:underline">
                      {request.client}
                    </Link>
                    {`: ${formatMoney(request.amount, request.currency)} for ${what(request)}`}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {formatDate(request.decidedAt)}, by {request.decidedBy}
                    {request.reason ? `. ${request.reason}` : ""}
                  </p>
                </div>
                <StatusBadge tone={request.status === "approved" ? "green" : "red"}>
                  {request.status === "approved" ? "Approved" : "Rejected"}
                </StatusBadge>
              </li>
            ))}
          </ul>
          <p className="mt-4 text-sm text-muted-foreground">
            These show what the client reported. To undo an approved one, open the client and remove the payment.
          </p>
        </SectionCard>
      ) : null}
    </div>
  );
}
