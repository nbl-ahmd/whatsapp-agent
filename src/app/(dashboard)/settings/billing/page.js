"use client";

import { useState } from "react";
import { OPERATOR } from "@/config/operator";
import { METHOD_NAMES, PAYMENT_STATES, PLAN_NAMES } from "@/config/plans";
import { formatPaidUntil, formatDate } from "@/lib/format";
import { formatMoney } from "@/lib/money";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { Pay } from "@/components/billing/PayForm";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Progress } from "@/components/ui/progress";

function Meter({ label, used, limit }) {
  const full = limit !== null && used >= limit;
  return (
    <div className="space-y-1.5">
      <div className="flex justify-between gap-4">
        <dt className="first-letter:uppercase">{label}</dt>
        <dd className={`tabular-nums ${full ? "font-medium text-rose-700 dark:text-rose-300" : "text-muted-foreground"}`}>
          {used.toLocaleString()}
          {limit === null ? "" : ` of ${limit.toLocaleString()}`}
        </dd>
      </div>
      {limit === null ? null : <Progress aria-label={label} value={Math.min(100, (used / Math.max(1, limit)) * 100)} />}
    </div>
  );
}

function Credits({ credits, canBuy }) {
  const { left, used, monthly, extra } = credits;
  return (
    <SectionCard title="AI credits" description="One credit is one answer from the AI. Your team's own replies are free.">
      <p className="text-3xl font-semibold tracking-tight tabular-nums">
        {left === null ? "No limit" : left.toLocaleString()}
        {left === null ? null : <span className="ml-2 text-sm font-normal tracking-normal text-muted-foreground">left</span>}
      </p>
      <dl className="mt-4 space-y-4 text-sm">
        <Meter label="Used this month" used={used} limit={monthly} />
      </dl>
      <p className="mt-3 text-sm text-muted-foreground">
        {extra ? `You also have ${extra.toLocaleString()} extra credits, which do not expire. ` : ""}
        Monthly credits start again on the 1st.
      </p>
      {left === 0 ? (
        <p className="mt-3 text-sm">
          Your credits are used up, so new chats go to your team. {canBuy ? "You can buy more above." : "Contact us for more."} In chats your team took over, switch the AI
          back on in the Inbox when you are ready.
        </p>
      ) : credits.low ? (
        <p className="mt-3 text-sm">You are almost out. At zero, new chats go to your team instead of the AI.</p>
      ) : null}
    </SectionCard>
  );
}

const CATEGORIES = {
  marketing: "Marketing",
  marketing_lite: "Marketing",
  utility: "Updates (utility)",
  authentication: "Login codes",
  "authentication-international": "Login codes, international",
  service: "Replies to customers",
};

/** What Meta will charge for, from its own delivery reports. The prices are Meta's, so none are shown. */
function MetaCharges({ messages }) {
  const { categories, replies, repliesIncluded } = messages;
  return (
    <SectionCard title="What Meta counts" description="Meta charges you directly for WhatsApp messages. These are this month's, in its own groups.">
      <dl className="space-y-4 text-sm">
        {categories.map(({ category, charged, free }) => (
          <div key={category} className="flex justify-between gap-4">
            <dt>{CATEGORIES[category] ?? category.replaceAll("_", " ")}</dt>
            <dd className="text-muted-foreground tabular-nums">
              {charged.toLocaleString()}
              {free ? ` and ${free.toLocaleString()} free` : ""}
            </dd>
          </div>
        ))}
        {replies.map(({ number, sent }) => (
          <Meter key={number} label={`Included replies used by ${number}`} used={sent} limit={repliesIncluded} />
        ))}
      </dl>
      {replies.some(({ sent }) => sent >= repliesIncluded * 0.8) ? (
        <p className="mt-3 text-sm">
          Almost all included replies are used. Check that WhatsApp Manager has a payment method, or Meta stops your replies.
        </p>
      ) : null}
    </SectionCard>
  );
}

export default function BillingPage() {
  const { isAdmin } = useAuth();
  const { data: loaded, error } = useResource("/api/organizations/billing", { enabled: isAdmin });
  const [changed, setChanged] = useState(null);
  const data = changed ?? loaded;
  if (!isAdmin) {
    return <p className="text-sm text-muted-foreground">Only the owner and admins can see the plan and payments.</p>;
  }
  if (error) return <ErrorAlert error={error} />;
  if (!data) return <LoadingRows rows={4} />;
  const state = PAYMENT_STATES[data.payment];
  const canPay = data.pay.plans.length > 0 || Boolean(data.pay.creditPrice);

  return (
    <>
      {data.paused ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="status">
          Your account is paused, so nothing is sent automatically. You can still read and answer chats. Contact us to start again.
        </p>
      ) : null}
      <SectionCard
        title={`${PLAN_NAMES[data.plan]} plan`}
        description={data.price === null ? undefined : `${formatMoney(data.price, data.currency)} a month`}
        action={data.payment === "none" ? null : <StatusBadge tone={state.tone}>{state.label}</StatusBadge>}
      >
        {data.paidUntil ? <p className="text-sm">Paid until {formatPaidUntil(data.paidUntil)}.</p> : null}
        {canPay || !data.howToPay ? null : (
          <div className="mt-3 text-sm first:mt-0">
            <p className="font-medium">How to pay</p>
            <p className="mt-1 break-words whitespace-pre-line text-muted-foreground">{data.howToPay}</p>
          </div>
        )}
        <p className="mt-3 text-sm text-muted-foreground first:mt-0">
          {canPay ? "Questions about your plan or a payment? Write to" : "To change your plan, buy AI credits or ask about a payment, write to"}{" "}
          <a href={`mailto:${OPERATOR.email}`} className="font-medium text-primary hover:underline">
            {OPERATOR.email}
          </a>
          . Meta charges you separately for WhatsApp messages.
        </p>
      </SectionCard>
      <Pay data={data} onDone={setChanged} />
      {data.credits ? <Credits credits={data.credits} canBuy={Boolean(data.pay.creditPrice)} /> : null}
      <SectionCard title="Your use" description={data.credits ? undefined : "You pay your AI company directly, so there are no credits to buy."}>
        <dl className="space-y-4 text-sm">
          {data.usage.items.map((item) => (
            <Meter key={item.key} label={item.label} used={item.used} limit={item.limit} />
          ))}
        </dl>
      </SectionCard>
      {data.metaMessages?.categories.length ? <MetaCharges messages={data.metaMessages} /> : null}
      <SectionCard title="Payments">
        {data.payments.length ? (
          <ul className="divide-y text-sm">
            {data.payments.map((payment) => (
              <li key={payment.id} className="flex justify-between gap-4 py-3 first:pt-0 last:pb-0">
                <div className="min-w-0">
                  <p>
                    {payment.kind === "plan"
                      ? `${PLAN_NAMES[payment.plan]} plan until ${formatPaidUntil(payment.paidUntil)}`
                      : `${payment.credits.toLocaleString()} AI credits`}
                  </p>
                  <p className="break-words text-muted-foreground">
                    {formatDate(payment.paidAt)}, {METHOD_NAMES[payment.method]}
                    {payment.reference ? `, ${payment.reference}` : ""}
                  </p>
                </div>
                <p className="shrink-0 font-medium tabular-nums">{formatMoney(payment.amount, payment.currency)}</p>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No payments yet.</p>
        )}
      </SectionCard>
    </>
  );
}
