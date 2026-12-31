"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { ArrowLeft, Check, Circle } from "lucide-react";
import { toast } from "sonner";
import { ACCOUNT_TYPE_NAMES } from "@/config/accountTypes";
import { LIMIT_NAMES, METHOD_NAMES, PAYMENT_STATES, PLAN_NAMES } from "@/config/plans";
import { api } from "@/lib/api";
import { creditsFor, suggestUntil } from "@/lib/billing";
import { formatPaidUntil, formatDate, formatRelative } from "@/lib/format";
import { formatCost, formatMoney, fromMinor, toMinor } from "@/lib/money";
import { useResource } from "@/lib/useResource";
import { Choice, Field, LimitFields } from "@/components/admin/fields";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

const FEATURES = {
  ai: { label: "AI replies", hint: "Off: people answer every chat." },
  voice: { label: "AI voice messages and calls", hint: "Off: the AI answers in text only." },
  campaigns: { label: "Campaigns", hint: "Off: no messages to many people at once." },
};
const CALLS = {
  callsAllowed: { label: "Voice calls", hint: "On: they can let the AI answer WhatsApp calls. Every minute is paid with our key." },
  callsStrict: { label: "Check before speaking on calls", hint: "For health businesses. The AI waits until the caller's words are checked. Safer, but slower to answer." },
};
const COST_KINDS = { chat: "Answers", hear: "Listening to voice messages", speak: "Speaking" };

function Ready({ steps }) {
  const left = steps.filter((step) => !step.done).length;
  return (
    <SectionCard title="Ready for customers?" description={left ? `${left} of ${steps.length} still to do` : "Everything is in place."}>
      <ul className="space-y-2 text-sm">
        {steps.map((step) => (
          <li key={step.label} className="flex items-center gap-2">
            {step.done ? (
              <Check className="size-4 text-emerald-600 dark:text-emerald-400" aria-label="Done" />
            ) : (
              <Circle className="size-4 text-muted-foreground" aria-label="To do" />
            )}
            <span className={step.done ? "text-muted-foreground" : ""}>{step.label}</span>
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function PlanAndType({ client, busy, save }) {
  const [plan, setPlan] = useState(client.plan);
  const [accountType, setAccountType] = useState(client.accountType);
  const [price, setPrice] = useState(fromMinor(client.price, client.currency));
  const [limits, setLimits] = useState(
    Object.fromEntries(Object.entries(client.limits).map(([key, limit]) => [key, limit === null ? "none" : String(limit)])),
  );
  const [own, setOwn] = useState(Object.keys(client.limits).length > 0);
  const inherited = Object.fromEntries(Object.keys(LIMIT_NAMES).map((key) => [key, "As in the plan"]));

  return (
    <SectionCard title="Plan and account type">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            accountType === "managed" &&
            client.accountType !== "managed" &&
            !window.confirm(`"${ACCOUNT_TYPE_NAMES.managed}" also gives them our Meta keys. Is their number in our own Meta account?`)
          )
            return;
          const chosen = own ? Object.entries(limits).filter(([, value]) => value !== "") : [];
          save(
            {
              plan,
              accountType,
              price: toMinor(price, client.currency),
              limits: Object.fromEntries(chosen.map(([key, value]) => [key, value === "none" ? null : value])),
            },
            "Saved",
          );
        }}
      >
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="client-type" label="Account type">
            <Choice id="client-type" value={accountType} onChange={setAccountType} options={ACCOUNT_TYPE_NAMES} />
          </Field>
          <Field id="client-plan" label="Plan">
            <Choice id="client-plan" value={plan} onChange={setPlan} options={PLAN_NAMES} />
          </Field>
          <Field id="client-price" label={`Agreed price (${client.currency})`} hint="For the plan chosen here">
            <Input
              id="client-price"
              inputMode="decimal"
              pattern="[0-9,]*([.][0-9]{1,2})?"
              title="An amount, such as 1999"
              value={price}
              placeholder="As in the plan"
              onChange={(event) => setPrice(event.target.value)}
            />
          </Field>
        </div>
        <div className="flex items-center gap-2">
          <Switch id="own-limits" checked={own} onCheckedChange={setOwn} />
          <Label htmlFor="own-limits">Give this client other limits than the plan</Label>
        </div>
        {own ? (
          <>
            <LimitFields prefix="client" values={limits} onChange={setLimits} placeholders={inherited} pattern="[0-9]*|none" />
            <p className="text-xs text-muted-foreground">Empty means as in the plan. Write &ldquo;none&rdquo; for no limit.</p>
          </>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy}>
            Save plan
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

function Payments({ client, busy, act, kind, setKind }) {
  const [plan, setPlan] = useState(client.plan === "trial" ? "starter" : client.plan);
  const planAmount = client.plan === "trial" ? "" : fromMinor(client.planPrice, client.currency);
  const [amount, setAmount] = useState(kind === "plan" ? planAmount : "");
  const [method, setMethod] = useState("upi");
  const [reference, setReference] = useState("");
  const [chosenUntil, setPaidUntil] = useState(null);
  const suggested = suggestUntil({ plan, currentPlan: client.plan, paidUntil: client.paidUntil });
  const paidUntil = chosenUntil ?? suggested;
  const [credits, setCredits] = useState("");
  // The same request sent twice is written down once.
  const [requestId] = useState(() => crypto.randomUUID());
  const amountField = (
    <Field id="pay-amount" label={`Amount (${client.currency})`}>
      <Input
        id="pay-amount"
        required
        inputMode="decimal"
        pattern="[0-9,]+([.][0-9]{1,2})?"
        title="An amount, such as 1999"
        value={amount}
        onChange={(event) => {
          setAmount(event.target.value);
          if (client.creditPrice) setCredits(String(creditsFor(toMinor(event.target.value, client.currency), client.creditPrice) || ""));
        }}
      />
    </Field>
  );

  return (
    <SectionCard
      title="Payments"
      description={client.paidUntil ? `Paid until ${formatPaidUntil(client.paidUntil)}` : "Nothing recorded yet"}
      action={<StatusBadge tone={PAYMENT_STATES[client.payment].tone}>{PAYMENT_STATES[client.payment].label}</StatusBadge>}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          act(
            () =>
              api.post(`/api/operator/clients/${client.id}/payments`, {
                kind,
                amount: toMinor(amount, client.currency),
                method,
                reference,
                requestId,
                ...(kind === "plan" ? { plan, paidUntil, currentPaidUntil: client.paidUntil } : { credits: Number(credits) }),
              }),
            "Payment recorded",
          );
        }}
      >
        <p className="text-sm text-muted-foreground">
          Record money after it has arrived. This does not charge anyone.
        </p>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field id="pay-kind" label="Paid for">
            <Choice id="pay-kind" value={kind} onChange={setKind} options={{ plan: "Plan", credits: "Extra AI credits" }} />
          </Field>
          {kind === "plan" ? (
            <>
              <Field id="pay-plan" label="Plan">
                <Choice id="pay-plan" value={plan} onChange={setPlan} options={PLAN_NAMES} />
              </Field>
              <Field id="pay-until" label="Paid until" hint={suggested ? undefined : `Still has ${PLAN_NAMES[client.plan]} time left. Choose the date yourself.`}>
                <Input id="pay-until" type="date" required value={paidUntil} onChange={(event) => setPaidUntil(event.target.value)} />
              </Field>
            </>
          ) : (
            <>
              {amountField}
              <Field
                id="pay-credits"
                label="Credits to add"
                hint={client.creditPrice ? `Worked out at ${formatMoney(client.creditPrice, client.currency)} each. You can change it.` : "Set a credit price in Plans and setup to fill this in for you."}
              >
                <Input id="pay-credits" type="number" min={1} required value={credits} onChange={(event) => setCredits(event.target.value)} />
              </Field>
            </>
          )}
          {kind === "plan" ? amountField : null}
          <Field id="pay-method" label="How">
            <Choice id="pay-method" value={method} onChange={setMethod} options={METHOD_NAMES} />
          </Field>
          <Field id="pay-reference" label="Reference">
            <Input id="pay-reference" maxLength={200} placeholder="UPI or bank number" value={reference} onChange={(event) => setReference(event.target.value)} />
          </Field>
        </div>
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy}>
            Record payment
          </Button>
        </div>
      </form>

      {client.payments.length ? (
        <ul className="mt-5 divide-y border-t">
          {client.payments.map((payment) => (
            <li key={payment.id} className="flex items-start justify-between gap-3 py-3 text-sm">
              <div className={`min-w-0 ${payment.voidedAt ? "text-muted-foreground line-through" : ""}`}>
                <p className="font-medium">
                  {formatMoney(payment.amount, payment.currency)} ·{" "}
                  {payment.kind === "plan"
                    ? `${PLAN_NAMES[payment.plan]} until ${formatPaidUntil(payment.paidUntil)}`
                    : `${payment.credits.toLocaleString()} credits`}
                </p>
                <p className="break-words text-muted-foreground">
                  {formatDate(payment.paidAt)}, {METHOD_NAMES[payment.method]}
                  {payment.reference ? `, ${payment.reference}` : ""}, by {payment.recordedBy}
                </p>
              </div>
              {payment.voidedAt ? (
                <span className="text-muted-foreground">Removed</span>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    const what = payment.kind === "plan" ? "The plan and date go back to what they were." : "Its credits are taken away again.";
                    if (!window.confirm(`Remove this payment? ${what} No money is returned.`)) return;
                    act(() => api.del(`/api/operator/clients/${client.id}/payments/${payment.id}`), "Payment removed");
                  }}
                >
                  Remove
                </Button>
              )}
            </li>
          ))}
        </ul>
      ) : null}
    </SectionCard>
  );
}

function Credits({ client, busy, act, sell }) {
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const { monthly, used, extra, left } = client.credits;
  if (client.accountType === "byok") {
    return (
      <SectionCard title="AI credits">
        <p className="text-sm text-muted-foreground">
          This client uses its own AI key, so it needs no credits and costs you nothing.
        </p>
      </SectionCard>
    );
  }
  return (
    <SectionCard
      title="AI credits"
      description="One credit is one AI answer. Monthly credits are used first, extra ones do not expire."
      action={
        <Button variant="outline" size="sm" onClick={sell}>
          Add for money received
        </Button>
      }
    >
      <dl className="grid grid-cols-3 gap-4">
        {[
          ["Left", left?.toLocaleString() ?? "No limit"],
          ["Used this month", `${used.toLocaleString()}${monthly === null ? "" : ` of ${monthly.toLocaleString()}`}`],
          ["Extra", extra.toLocaleString()],
        ].map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-0.5 font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      {left === 0 ? (
        <p className="mt-4 text-sm">
          New chats now go to a person. After you add credits, chats already handed over stay with a person until someone switches
          the AI back on in the Inbox.
        </p>
      ) : null}
      <form
        className="mt-5 grid gap-4 border-t pt-5 sm:grid-cols-[10rem_1fr_auto] sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          act(() => api.post(`/api/operator/clients/${client.id}/credits`, { amount: Number(amount), note }), "Credits changed");
        }}
      >
        <Field id="credit-amount" label="Give or take, no money">
          <Input id="credit-amount" type="number" required placeholder="100 or -100" value={amount} onChange={(event) => setAmount(event.target.value)} />
        </Field>
        <Field id="credit-note" label="Why">
          <Input id="credit-note" maxLength={200} placeholder="Free extra for the first month" value={note} onChange={(event) => setNote(event.target.value)} />
        </Field>
        <Button type="submit" disabled={busy}>
          Change
        </Button>
      </form>
      {client.creditChanges.length ? (
        <ul className="mt-4 space-y-1.5 text-sm text-muted-foreground">
          {client.creditChanges.map((entry) => (
            <li key={entry.id} className="tabular-nums">
              {formatDate(entry.createdAt)}: {entry.amount > 0 ? "+" : ""}
              {entry.amount.toLocaleString()} {entry.kind === "topup" ? "bought" : "changed by us"}
              {entry.note ? ` (${entry.note})` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </SectionCard>
  );
}

function Controls({ client, busy, save }) {
  return (
    <SectionCard title="Switches">
      <ul className="space-y-4">
        {Object.entries(FEATURES).map(([key, { label, hint }]) => (
          <li key={key} className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor={`feature-${key}`}>{label}</Label>
              <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
            </div>
            <Switch
              id={`feature-${key}`}
              disabled={busy}
              checked={!client.disabled.includes(key)}
              onCheckedChange={(on) =>
                save(
                  { disabled: on ? client.disabled.filter((entry) => entry !== key) : [...client.disabled, key] },
                  `${label} ${on ? "on" : "off"}`,
                )
              }
            />
          </li>
        ))}
        {Object.entries(CALLS).map(([key, { label, hint }]) => (
          <li key={key} className="flex items-start justify-between gap-4">
            <div>
              <Label htmlFor={`feature-${key}`}>{label}</Label>
              <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
            </div>
            <Switch
              id={`feature-${key}`}
              disabled={busy}
              checked={client[key]}
              onCheckedChange={(on) => save({ [key]: on }, `${label} ${on ? "on" : "off"}`)}
            />
          </li>
        ))}
      </ul>
      <div className="mt-5 border-t pt-5">
        <p className="text-sm text-muted-foreground">
          {client.paused
            ? "Paused. Nothing is sent automatically. The team can still sign in and reply."
            : "Pausing stops every automatic message. The team can still sign in and reply."}
        </p>
        <Button
          variant="outline"
          size="sm"
          className="mt-3"
          disabled={busy}
          onClick={() => {
            if (!client.paused && !window.confirm(`Pause ${client.name}? Their customers get no automatic replies until you resume it.`)) return;
            save({ paused: !client.paused }, client.paused ? "Running again" : "Paused");
          }}
        >
          {client.paused ? "Resume account" : "Pause account"}
        </Button>
      </div>
    </SectionCard>
  );
}

function Usage({ client }) {
  const total = client.costs.reduce((sum, row) => sum + (row.cost ?? 0), 0);
  return (
    <SectionCard title="Use this month">
      <dl className="space-y-3 text-sm">
        {client.usage.items.map((item) => (
          <div key={item.key} className="space-y-1.5">
            <div className="flex justify-between gap-4">
              <dt className="first-letter:uppercase">{item.label}</dt>
              <dd className="text-muted-foreground tabular-nums">
                {item.used.toLocaleString()}
                {item.limit === null ? "" : ` of ${item.limit.toLocaleString()}`}
              </dd>
            </div>
            {item.limit === null ? null : (
              <Progress aria-label={item.label} value={Math.min(100, (item.used / Math.max(1, item.limit)) * 100)} />
            )}
          </div>
        ))}
      </dl>
      {client.costs.length ? (
        <dl className="mt-5 space-y-2 border-t pt-4 text-sm">
          {client.costs.map((row) => (
            <div key={`${row.kind}-${row.model}`} className="flex justify-between gap-4">
              <dt>
                {COST_KINDS[row.kind] ?? row.kind}
                <span className="block text-xs text-muted-foreground">
                  {row.model}, {row.requests.toLocaleString()} requests
                </span>
              </dt>
              <dd className="tabular-nums">{formatCost(row.cost)}</dd>
            </div>
          ))}
          <div className="flex justify-between gap-4 font-medium">
            <dt>Our AI cost, estimated</dt>
            <dd className="tabular-nums">{formatCost(total)}</dd>
          </div>
        </dl>
      ) : null}
    </SectionCard>
  );
}

function People({ client, busy, act }) {
  const change = (person, data, message) =>
    act(() => api.patch(`/api/operator/clients/${client.id}/users/${person.id}`, data), message);
  return (
    <SectionCard title="People">
      <ul className="divide-y">
        {client.users.map((person) => (
          <li key={person.id} className="flex flex-wrap items-center justify-between gap-2 py-3 first:pt-0 last:pb-0">
            <div className="min-w-0 text-sm">
              <p className="truncate font-medium">
                {person.name} {person.isActive ? null : <StatusBadge tone="red">Blocked</StatusBadge>}
              </p>
              <p className="truncate text-muted-foreground">{person.email}</p>
              <p className="text-xs text-muted-foreground">
                <span className="capitalize">{person.role.toLowerCase()}</span>, last login{" "}
                {person.lastLoginAt ? formatRelative(person.lastLoginAt) : "never"}
              </p>
            </div>
            {person.isOperator ? (
              <StatusBadge>Runs this service</StatusBadge>
            ) : (
              <div className="flex gap-1">
                <Button variant="ghost" size="sm" disabled={busy} onClick={() => change(person, { signOut: true }, "Signed out everywhere")}>
                  Sign out
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (person.isActive && !window.confirm(`Block ${person.name}? They are signed out and cannot come back until you allow it.`)) return;
                    change(person, { isActive: !person.isActive }, person.isActive ? "Blocked" : "Allowed again");
                  }}
                >
                  {person.isActive ? "Block" : "Allow"}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </SectionCard>
  );
}

function Note({ client, busy, save }) {
  const [note, setNote] = useState(client.note);
  return (
    <SectionCard title="Private note" description="Only people with Admin see this. Never keep passwords or keys here.">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          save({ note }, "Note saved");
        }}
      >
        <Label htmlFor="client-note" className="sr-only">
          Private note
        </Label>
        <Textarea id="client-note" rows={4} maxLength={4000} value={note} onChange={(event) => setNote(event.target.value)} />
        <div className="flex justify-end">
          <Button type="submit" size="sm" disabled={busy || note === client.note}>
            Save note
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}

export default function ClientPage() {
  const { id } = useParams();
  const { data, error: loadError } = useResource(`/api/operator/clients/${id}`);
  const [changed, setChanged] = useState(null);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [payKind, setPayKind] = useState("plan");
  const client = changed ?? data;

  /** Every change answers with the client as it is now. */
  async function act(task, message) {
    setBusy(true);
    setError(null);
    try {
      setChanged(await task());
      setVersion((value) => value + 1);
      toast.success(message);
    } catch (caught) {
      setError(caught);
      toast.error(caught.message);
    } finally {
      setBusy(false);
    }
  }
  const save = (changes, message) => act(() => api.patch(`/api/operator/clients/${id}`, changes), message);

  if (loadError) return <ErrorAlert error={loadError} />;
  if (!client) return <LoadingRows rows={5} />;
  const shared = { client, busy, act, save };
  // Forms start again from what was saved.
  const fresh = (name) => `${name}-${version}`;

  return (
    <>
      <div>
        <Link href="/admin" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="size-4" />
          All clients
        </Link>
        <h2 className="mt-2 text-xl font-semibold tracking-tight break-words">{client.name}</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {[
            `Joined ${formatDate(client.createdAt)}`,
            ...client.numbers.map((number) => `WhatsApp ${number.displayPhoneNumber}`),
            ...client.instagram.filter((account) => account.username).map((account) => `Instagram @${account.username}`),
          ].join(" · ")}
        </p>
      </div>
      <ErrorAlert error={error} />
      {client.toCheck ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-4">
          <p className="text-sm">
            <strong>They say they have paid.</strong> Check that the money arrived, then approve it.
          </p>
          <Button size="sm" asChild>
            <Link href="/admin/payments">Check payment</Link>
          </Button>
        </div>
      ) : null}
      {client.request ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-primary/5 p-4">
          <p className="text-sm">
            <strong>They asked for {ACCOUNT_TYPE_NAMES[client.request]}.</strong>{" "}
            {client.request === "managed"
              ? "This also gives them our Meta keys, so use it only when their number is in our own Meta account."
              : "Approving it lets them use our AI key, within their credits."}
          </p>
          <Button size="sm" disabled={busy} onClick={() => save({ accountType: client.request }, "Approved")}>
            Approve {ACCOUNT_TYPE_NAMES[client.request]}
          </Button>
        </div>
      ) : null}
      <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-5 xl:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-5">
          <PlanAndType key={fresh("plan")} {...shared} />
          <Payments key={`${fresh("payments")}-${payKind}`} {...shared} kind={payKind} setKind={setPayKind} />
          <Credits
            key={fresh("credits")}
            {...shared}
            sell={() => {
              setPayKind("credits");
              // The form is drawn again for credits first.
              setTimeout(() => document.getElementById("pay-amount")?.focus(), 50);
            }}
          />
          <People {...shared} />
        </div>
        <div className="space-y-5">
          <Ready steps={client.ready} />
          <Controls {...shared} />
          <Usage client={client} />
          <Note {...shared} />
        </div>
      </div>
    </>
  );
}
