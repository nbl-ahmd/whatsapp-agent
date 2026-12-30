"use client";

import { useState } from "react";
import { toast } from "sonner";
import { METHOD_NAMES, PLAN_NAMES } from "@/config/plans";
import { api } from "@/lib/api";
import { creditsFor } from "@/lib/billing";
import { formatDate } from "@/lib/format";
import { formatMoney, toMinor } from "@/lib/money";
import { Choice, Field } from "@/components/admin/fields";
import { ErrorAlert, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

const MONTHS = { 1: "1 month", 3: "3 months", 6: "6 months", 12: "12 months" };

/** Choose, pay outside the app, then tell us. Nothing changes until we have checked it. */
function Form({ data, onDone }) {
  const { plans, creditPrice } = data.pay;
  const [kind, setKind] = useState(plans.length ? "plan" : "credits");
  const [plan, setPlan] = useState((plans.find(({ name }) => name === data.plan) ?? plans[0])?.name);
  const [months, setMonths] = useState("1");
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("upi");
  const [reference, setReference] = useState("");
  const [requestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const total = kind === "plan" ? plans.find(({ name }) => name === plan).price * Number(months) : toMinor(amount, data.currency);
  const credits = kind === "credits" ? creditsFor(total, creditPrice) : 0;

  async function send(event) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.post("/api/organizations/billing/requests", {
        kind,
        method,
        reference,
        requestId,
        ...(kind === "plan" ? { plan, months: Number(months) } : { amount: total }),
      });
      toast.success("Sent. We will check it and tell you here.");
      onDone(result);
    } catch (caught) {
      setError(caught);
      setBusy(false);
    }
  }

  return (
    <form className="space-y-5" onSubmit={send}>
      <ErrorAlert error={error} />
      <div className="grid gap-4 sm:grid-cols-3">
        {plans.length && creditPrice ? (
          <Field id="report-kind" label="What are you paying for?">
            <Choice id="report-kind" value={kind} onChange={setKind} options={{ plan: "My plan", credits: "Extra AI credits" }} />
          </Field>
        ) : null}
        {kind === "plan" ? (
          <>
            <Field id="report-plan" label="Plan">
              <Choice
                id="report-plan"
                value={plan}
                onChange={setPlan}
                options={Object.fromEntries(plans.map(({ name, price }) => [name, `${PLAN_NAMES[name]}, ${formatMoney(price, data.currency)} a month`]))}
              />
            </Field>
            <Field id="report-months" label="For how long">
              <Choice id="report-months" value={months} onChange={setMonths} options={MONTHS} />
            </Field>
          </>
        ) : (
          <Field
            id="report-amount"
            label={`Amount (${data.currency})`}
            hint={credits ? `Gives you ${credits.toLocaleString()} credits` : `One credit costs ${formatMoney(creditPrice, data.currency)}`}
          >
            <Input
              id="report-amount"
              required
              inputMode="decimal"
              pattern="[0-9,]+([.][0-9]{1,2})?"
              title="An amount, such as 500"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </Field>
        )}
      </div>

      <div className="rounded-lg bg-muted/60 p-4 text-sm">
        <p className="font-medium">{total > 0 ? `Pay ${formatMoney(total, data.currency)} first` : "Pay first"}</p>
        <p className="mt-1 break-words whitespace-pre-line text-muted-foreground">
          {data.howToPay || "Ask us where to send the money."}
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Field id="report-method" label="How did you pay?">
          <Choice id="report-method" value={method} onChange={setMethod} options={METHOD_NAMES} />
        </Field>
        <Field
          id="report-reference"
          label={method === "cash" ? "Note, if any" : "Payment reference"}
          hint={method === "upi" ? "The 12-digit UPI or UTR number in your payment app" : undefined}
          className="sm:col-span-2"
        >
          <Input
            id="report-reference"
            required={method !== "cash"}
            maxLength={200}
            autoComplete="off"
            value={reference}
            onChange={(event) => setReference(event.target.value)}
          />
        </Field>
      </div>
      <div className="flex justify-end">
        <Button type="submit" disabled={busy}>
          I have paid
        </Button>
      </div>
    </form>
  );
}

export function Pay({ data, onDone }) {
  const [round, setRound] = useState(0);
  const [cancelling, setCancelling] = useState(false);
  const canPay = data.pay.plans.length > 0 || Boolean(data.pay.creditPrice);
  if (!canPay && !data.requests.length) return null;

  async function cancel(request) {
    if (!window.confirm("Cancel this? Do it only if you have not paid. If you have, we will still check it.")) return;
    setCancelling(true);
    try {
      onDone(await api.del(`/api/organizations/billing/requests/${request.id}`));
    } catch (caught) {
      toast.error(caught.message);
    } finally {
      setCancelling(false);
    }
  }

  return (
    <SectionCard title="Make a payment" description="Pay us, then tell us here. We check it and switch it on.">
      {data.requests.length ? (
        <ul className="mb-5 divide-y rounded-lg border text-sm">
          {data.requests.map((request) => (
            <li key={request.id} className="flex items-start justify-between gap-3 p-3">
              <div className="min-w-0">
                <p className="font-medium">
                  {formatMoney(request.amount, request.currency)} for{" "}
                  {request.kind === "plan"
                    ? `${PLAN_NAMES[request.plan]}, ${request.months} ${request.months === 1 ? "month" : "months"}`
                    : `${request.credits.toLocaleString()} AI credits`}
                </p>
                <p className="break-words text-muted-foreground">
                  {formatDate(request.createdAt)}, {METHOD_NAMES[request.method]}
                  {request.reference ? `, ${request.reference}` : ""}
                </p>
                {request.reason ? <p className="mt-1 break-words">Not accepted: {request.reason}</p> : null}
              </div>
              {request.status === "pending" ? (
                <div className="flex shrink-0 flex-col items-end gap-1">
                  <StatusBadge tone="amber">Being checked</StatusBadge>
                  <Button variant="ghost" size="sm" disabled={cancelling} onClick={() => cancel(request)}>
                    Cancel
                  </Button>
                </div>
              ) : (
                <StatusBadge tone="red">Not accepted</StatusBadge>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {canPay ? (
        <Form
          key={round}
          data={data}
          onDone={(result) => {
            setRound((value) => value + 1);
            onDone(result);
          }}
        />
      ) : null}
    </SectionCard>
  );
}
