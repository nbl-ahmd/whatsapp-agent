"use client";

import { useState } from "react";
import { toast } from "sonner";
import { PLAN_NAMES } from "@/config/plans";
import { api } from "@/lib/api";
import { creditsFor } from "@/lib/billing";
import { formatMoney, fromMinor, toMinor } from "@/lib/money";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { Field, LimitFields } from "@/components/admin/fields";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";

const asText = (limits) =>
  Object.fromEntries(Object.entries(limits).map(([key, limit]) => [key, limit === null ? "" : String(limit)]));

/** Sends one change and shows what came of it. */
function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async (task, message) => {
    setBusy(true);
    setError(null);
    try {
      const result = await task();
      toast.success(message);
      return result;
    } catch (caught) {
      setError(caught);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run };
}

function PlanForm({ plan, currency, reload }) {
  const [price, setPrice] = useState(fromMinor(plan.price, currency));
  const [limits, setLimits] = useState(asText(plan.limits));
  const { busy, error, run } = useSave();

  async function save(event) {
    event.preventDefault();
    const saved = await run(
      () => api.patch(`/api/operator/plans/${plan.name}`, { price: toMinor(price, currency), limits }),
      `${PLAN_NAMES[plan.name]} saved`,
    );
    if (saved) reload();
  }

  return (
    <SectionCard title={PLAN_NAMES[plan.name]} action={plan.price === null ? <StatusBadge tone="amber">No price yet</StatusBadge> : null}>
      <form className="space-y-4" onSubmit={save}>
        <ErrorAlert error={error} />
        <Field id={`${plan.name}-price`} label={`Price a month (${currency})`} className="sm:max-w-56">
          <Input
            id={`${plan.name}-price`}
            inputMode="decimal"
            pattern="[0-9,]*([.][0-9]{1,2})?"
            title="An amount, such as 1999"
            value={price}
            placeholder="Not set"
            onChange={(event) => setPrice(event.target.value)}
          />
        </Field>
        <LimitFields
          prefix={plan.name}
          values={limits}
          onChange={setLimits}
          placeholders={new Proxy({}, { get: () => "No limit" })}
        />
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy}>
            Save {PLAN_NAMES[plan.name]}
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

function HowToPay({ platform, reload }) {
  const [currency, setCurrency] = useState(platform.currency);
  const [howToPay, setHowToPay] = useState(platform.howToPay);
  const [creditPrice, setCreditPrice] = useState(fromMinor(platform.creditPrice, platform.currency));
  const per500 = creditsFor(toMinor("500", platform.currency), toMinor(creditPrice, platform.currency));
  const { busy, error, run } = useSave();

  async function save(event) {
    event.preventDefault();
    if (await run(() => api.patch("/api/operator/platform", { currency, howToPay, creditPrice: toMinor(creditPrice, currency) }), "Saved")) reload();
  }

  return (
    <SectionCard title="How clients pay you" description="Clients see this on their Plan and payments page, and tell you there when they have paid.">
      <form className="space-y-4" onSubmit={save}>
        <ErrorAlert error={error} />
        <Field id="how-to-pay" label="Instructions" hint="For example your UPI ID, bank details, or a payment link. No passwords.">
          <Textarea id="how-to-pay" rows={4} maxLength={2000} value={howToPay} onChange={(event) => setHowToPay(event.target.value)} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            id="credit-price"
            label={`Price of one AI credit (${currency})`}
            hint={per500 ? `${formatMoney(toMinor("500", currency), currency)} gives ${per500.toLocaleString()} credits` : "One credit is one AI answer. Empty: clients cannot buy credits."}
          >
            <Input
              id="credit-price"
              inputMode="decimal"
              pattern="[0-9,]*([.][0-9]{1,2})?"
              title="An amount, such as 0.50"
              placeholder="Not set"
              value={creditPrice}
              onChange={(event) => setCreditPrice(event.target.value)}
            />
          </Field>
          <Field id="currency" label="Currency" hint="Three letters, such as INR">
            <Input id="currency" required maxLength={3} pattern="[A-Za-z]{3}" value={currency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
          </Field>
        </div>
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy}>
            Save
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

function Operators({ operators, reload }) {
  const { user } = useAuth();
  const [email, setEmail] = useState("");
  const { busy, error, run } = useSave();
  const change = (address, isOperator, message) =>
    run(() => api.post("/api/operator/operators", { email: address, isOperator }), message);

  return (
    <SectionCard title="Who can open Admin" description="They can see and change every business. Add only people you fully trust.">
      <div className="space-y-4">
        <ErrorAlert error={error} />
        <ul className="divide-y">
          {operators.map((person) => (
            <li key={person.id} className="flex items-center justify-between gap-3 py-2.5">
              <div className="min-w-0 text-sm">
                <p className="truncate font-medium">{person.name}</p>
                <p className="truncate text-muted-foreground">{person.email}</p>
              </div>
              {person.id === user.id ? (
                <span className="text-sm text-muted-foreground">You</span>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={async () => {
                    if (!window.confirm(`Remove ${person.name} from Admin? Their own account stays.`)) return;
                    if (await change(person.email, false, "Removed")) reload();
                  }}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!window.confirm(`Let ${email} see and change every business?`)) return;
            if (await change(email, true, "Added")) {
              setEmail("");
              reload();
            }
          }}
        >
          <Field id="operator-email" label="Add someone by the email they sign in with" className="flex-1">
            <Input id="operator-email" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
          </Field>
          <Button type="submit" disabled={busy}>
            Add
          </Button>
        </form>
      </div>
    </SectionCard>
  );
}

function OurAi({ ai }) {
  const { busy, error, run } = useSave();
  return (
    <SectionCard
      title="Our AI key"
      description={ai.ready ? `Used by AI included clients, with ${ai.model}.` : "There is no AI key on the server, so AI included clients get no answers."}
      action={
        ai.ready ? (
          <Button variant="outline" size="sm" disabled={busy} onClick={() => run(() => api.post("/api/operator/test-ai", {}), "The AI answered")}>
            {busy ? "Asking" : "Test it"}
          </Button>
        ) : null
      }
    >
      <ErrorAlert error={error} />
      <p className="text-sm text-muted-foreground">
        The key is kept on the server and never shown here. Check with Google that billing is on before a client goes live.
      </p>
    </SectionCard>
  );
}

export default function PlansPage() {
  const { data, error, reload } = useResource("/api/operator/platform", { keepPrevious: true });
  if (error) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={4} />;
  return (
    <div className="max-w-4xl space-y-5">
      <p className="text-sm text-muted-foreground">
        A change here applies at once to every client on that plan. Leave a limit empty for no limit. You can give one client
        other numbers on their own page.
      </p>
      {data.plans.map((plan) => (
        <PlanForm key={`${plan.name}-${data.currency}`} plan={plan} currency={data.currency} reload={reload} />
      ))}
      <HowToPay platform={data} reload={reload} />
      <OurAi ai={data.ai} />
      <Operators operators={data.operators} reload={reload} />
    </div>
  );
}
