"use client";

import Link from "next/link";
import { useState } from "react";
import { CheckCircle2, CircleAlert, Info, Loader2, MessageCircle, XCircle } from "lucide-react";
import { toast } from "sonner";
import { weSetUp } from "@/config/accountTypes";
import { API_URL, api } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { CopyField } from "@/components/CopyField";
import { SecretField } from "@/components/SecretField";
import { HowTo } from "@/components/setup/HowTo";
import { FullStepsToggle, WeDoThisNote } from "@/components/setup/WeDoThis";
import { SetupStep } from "@/components/SetupStep";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { EmbeddedSignup } from "@/components/whatsapp/EmbeddedSignup";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/**
 * Put a WhatsApp number on the air, one step at a time. Each step's tick is read
 * from the server, so it reflects what works rather than what was clicked.
 * Secrets are write-only: the browser never gets them back.
 */

const CHECK_ICON = {
  ok: <CheckCircle2 className="size-4 text-emerald-600" />,
  warning: <CircleAlert className="size-4 text-amber-600" />,
  error: <XCircle className="size-4 text-rose-600" />,
};

function CheckList({ checks }) {
  return (
    <ul className="divide-y rounded-lg border">
      {checks.map((entry) => (
        <li key={entry.id} className="flex items-start gap-2 px-3 py-2 text-sm">
          <span className="mt-0.5" role="img" aria-label={entry.status}>
            {CHECK_ICON[entry.status] ?? <Info className="size-4 text-muted-foreground" />}
          </span>
          <span className="min-w-0">
            <span className="font-medium">{entry.label}</span>
            {entry.detail ? <span className="block text-muted-foreground">{entry.detail}</span> : null}
            {entry.fix ? <span className="block">{entry.fix}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}

// Meta puts these values close together, so the wrong one is easily copied.
const tokenWarning = (value = "") =>
  value.trim() && !/^EAA/.test(value.trim()) ? "This does not look like an access token. Those start with EAA." : null;
const secretWarning = (value = "") =>
  value.trim() && !/^[0-9a-f]{32}$/i.test(value.trim())
    ? "This does not look like an app secret. It has 32 characters: numbers and the letters a to f."
    : null;

const randomToken = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");

export function WhatsAppConnection() {
  const { isAdmin } = useAuth();
  const settings = useResource("/api/settings");
  const numbers = useResource("/api/whatsapp/numbers");
  // Keeps asking, so the last step ticks itself when the first message lands.
  const webhook = useResource("/api/whatsapp/webhook-status", { refreshMs: 6_000 });

  const onboarding = useResource("/api/organizations/onboarding");
  const signup = useResource("/api/whatsapp/meta/embedded-signup", { enabled: isAdmin });

  const [technical, setTechnical] = useState(false);
  const [keys, setKeys] = useState({});
  const [newToken, setNewToken] = useState("");
  const [wabaId, setWabaId] = useState("");
  const [found, setFound] = useState(null);
  const [checks, setChecks] = useState(null);
  const [version, setVersion] = useState(null);
  const [pins, setPins] = useState({});
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  if (settings.error) return <ErrorAlert error={settings.error} />;
  if (!settings.data || !numbers.data || (!onboarding.data && !onboarding.error) || signup.loading) return <LoadingRows rows={4} />;

  const { meta, accountType } = settings.data;
  const managed = accountType === "managed";
  // In Meta's window everyone can connect by themselves, so nobody waits for us.
  const canSignUp = Boolean(signup.data?.available);
  const assisted = weSetUp(onboarding.data) && !canSignUp;
  const showSteps = technical || !(assisted || canSignUp);
  const list = numbers.data.phoneNumbers;
  const live = list.filter((number) => number.providerMode !== "simulator");
  // Newest first: after replacing a number, the old one is rarely the one meant.
  const throughOurApp = live.filter((number) => number.account?.connectionMethod === "embedded_signup");
  const target = live.find((number) => number.id === picked) ?? live.at(-1) ?? null;
  const callbackUrl = webhook.data?.callbackUrl ?? `${API_URL}/api/webhooks/whatsapp`;
  const hasKeys = meta.accessTokenConfigured && meta.appSecretConfigured;
  // With our shared token the server refuses: it opens other businesses too.
  const canLookUp = meta.accessTokenConfigured && meta.source.accessToken === "settings";
  const canSaveKeys = Object.values(keys).some((value) => value?.trim());

  async function run(name, task) {
    setBusy(name);
    setError(null);
    try {
      await task();
    } catch (caught) {
      setError(caught);
    } finally {
      setBusy(null);
    }
  }

  const saveMeta = (values, message) =>
    run("keys", async () => {
      await api.patch("/api/settings", { meta: values });
      setKeys({});
      toast.success(message);
      settings.reload();
      webhook.reload();
    });

  const generateToken = () =>
    run("token", async () => {
      const token = randomToken();
      await api.patch("/api/settings", { meta: { verifyToken: token } });
      setNewToken(token);
      settings.reload();
    });

  const lookUp = () =>
    run("lookup", async () => {
      setFound(null);
      setFound(await api.get("/api/whatsapp/meta/accounts"));
    });

  const find = (event) => {
    event.preventDefault();
    run("find", async () => {
      setFound(null);
      const result = await api
        .post("/api/whatsapp/meta/discover", { wabaId: wabaId.trim() })
        .catch(async (refused) => {
          // Show what the token can open, or why it opens nothing.
          if (canLookUp) setFound(await api.get("/api/whatsapp/meta/accounts").catch(() => null));
          throw refused;
        });
      setFound({
        accounts: [{ id: result.waba.id, name: result.waba.name, phoneNumbers: result.phoneNumbers }],
        connectedPhoneNumberIds: result.connectedPhoneNumberIds,
      });
      if (result.phoneNumbers.length === 0) {
        throw new Error("Meta returned no numbers for that account ID. Check that you copied the Messaging account ID, not the Phone number ID.");
      }
    });
  };

  const connect = (number, account) =>
    run(`connect:${number.phoneNumberId}`, async () => {
      await api.post("/api/whatsapp/meta/connect", {
        wabaId: account.id,
        phoneNumberId: number.phoneNumberId,
      });
      toast.success(`${number.displayPhoneNumber ?? "Number"} connected`);
      setFound(null);
      numbers.reload();
      webhook.reload();
    });

  const subscribe = () =>
    run("subscribe", async () => {
      const result = await api.post("/api/whatsapp/webhook/subscribe", { phoneNumberId: target?.id });
      if (!result.ok) throw new Error("Meta did not confirm. Run the connection check below.");
      toast.success("Meta will now send messages here");
    });

  const check = () =>
    run("check", async () => {
      setChecks(null);
      const [report, handshake] = await Promise.all([
        api.post("/api/whatsapp/diagnostics", { phoneNumberId: target?.id }),
        api.post("/api/whatsapp/webhook-test"),
      ]);
      const seen = new Set(report.checks.map((entry) => entry.id));
      setChecks([...report.checks, ...handshake.checks.filter((entry) => !seen.has(entry.id))]);
    });

  const activate = (event, number) => {
    event.preventDefault();
    run(`activate:${number.id}`, async () => {
      const { phoneNumber } = await api.post(`/api/whatsapp/numbers/${number.id}/activate`, {
        pin: pins[number.id],
      });
      setPins({ ...pins, [number.id]: "" });
      if (phoneNumber.status === "CONNECTED") toast.success(`${number.displayPhoneNumber} is active`);
      else toast.info("Meta accepted it, but still shows the number as pending. Check again in a few minutes.");
      numbers.reload();
    });
  };

  const addPractice = () =>
    run("practice", async () => {
      await api.post("/api/whatsapp/accounts", {
        name: "Practice number",
        phoneNumberId: `sim_${crypto.randomUUID()}`,
        displayPhoneNumber: "+10000000000",
        providerMode: "simulator",
      });
      toast.success("Practice number added");
      numbers.reload();
    });

  const remove = (number) => {
    if (!window.confirm(`Disconnect ${number.displayPhoneNumber}? It stops sending and receiving. Your chats stay here.`)) return;
    run(`remove:${number.id}`, async () => {
      await api.del(`/api/whatsapp/numbers/${number.id}`);
      toast.success("Number disconnected");
      numbers.reload();
    });
  };

  const spin = (name) => (busy === name ? <Loader2 className="animate-spin" /> : null);

  const idForm = (
    <form className="flex flex-wrap items-end gap-2" onSubmit={find}>
      <div className="min-w-60 flex-1 space-y-1.5">
        <Label htmlFor="waba-id">Messaging account ID</Label>
        <Input
          id="waba-id"
          inputMode="numeric"
          required
          value={wabaId}
          onChange={(event) => setWabaId(event.target.value)}
          placeholder="Older apps: WhatsApp Business Account ID"
          disabled={!isAdmin}
        />
      </div>
      <Button type="submit" variant={canLookUp ? "outline" : "default"} disabled={!isAdmin || busy !== null || !meta.accessTokenConfigured}>
        {spin("find")}
        {canLookUp ? "Look up this ID" : "Find numbers"}
      </Button>
    </form>
  );

  const numberPicker = (id) =>
    live.length > 1 ? (
      <div className="space-y-1.5">
        <Label htmlFor={id}>Number</Label>
        <select
          id={id}
          className="h-9 w-full max-w-60 rounded-md border bg-background px-2 text-sm"
          value={target?.id}
          onChange={(event) => {
            setPicked(event.target.value);
            setChecks(null);
          }}
        >
          {live.map((number) => (
            <option key={number.id} value={number.id}>
              {number.displayPhoneNumber}
            </option>
          ))}
        </select>
      </div>
    ) : null;

  const keysForm = (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        // A blank field means "keep it"; sending it would erase the key.
        const filled = Object.entries(keys).filter(([, value]) => value.trim());
        saveMeta(Object.fromEntries(filled), "Keys saved");
      }}
    >
      <SecretField
        id="wa-token"
        label="Access token"
        stored={meta.stored.accessToken}
        value={keys.accessToken}
        onChange={(accessToken) => setKeys({ ...keys, accessToken })}
        onClear={() => window.confirm("Remove the saved access token?") && saveMeta({ accessToken: "" }, "Removed")}
        disabled={!isAdmin}
        warning={tokenWarning(keys.accessToken)}
        hint="Lets this app send messages from your number."
      />
      <HowTo id="permanentToken" />
      <HowTo id="temporaryToken" />
      <SecretField
        id="wa-secret"
        label="App secret"
        stored={meta.stored.appSecret}
        value={keys.appSecret}
        onChange={(appSecret) => setKeys({ ...keys, appSecret })}
        onClear={() => window.confirm("Remove the saved app secret?") && saveMeta({ appSecret: "" }, "Removed")}
        disabled={!isAdmin}
        warning={secretWarning(keys.appSecret)}
        hint="Proves that incoming messages really come from Meta. They are refused without it."
      />
      <HowTo id="appSecret" />
      <Button type="submit" size="sm" disabled={!isAdmin || busy !== null || !canSaveKeys}>
        {spin("keys")}
        Save keys
      </Button>
    </form>
  );

  const receiving = (
    <Button size="sm" disabled={!isAdmin || busy !== null || !target} onClick={subscribe}>
      {spin("subscribe")}
      Turn on incoming messages
    </Button>
  );

  const webhookFields = (
    <>
      <p className="text-sm text-muted-foreground">
        Meta needs these two values, so that it knows where to deliver your messages.
      </p>
      <CopyField label="Callback URL" value={callbackUrl} />
      {newToken ? (
        <CopyField
          label="Verify token"
          value={newToken}
          hint="Copy it now. It is saved here but not shown again."
        />
      ) : (
        <div className="space-y-1.5">
          <p className="text-sm font-medium">Verify token</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={!isAdmin || busy !== null}
              onClick={() => {
                const replace =
                  !meta.stored.verifyToken ||
                  window.confirm("Make a new verify token? You will need to paste it into Meta again.");
                if (replace) generateToken();
              }}
            >
              {spin("token")}
              {meta.stored.verifyToken ? "Make a new one" : "Make a verify token"}
            </Button>
            {meta.stored.verifyToken ? <StatusBadge tone="green">Saved</StatusBadge> : null}
          </div>
        </div>
      )}
      <HowTo id="webhook" />
    </>
  );

  return (
    <div className="max-w-3xl space-y-5">
      <ErrorAlert error={error} />
      {isAdmin ? null : (
        <p className="text-sm text-muted-foreground">Only owners and admins can change the connection.</p>
      )}

      {list.length > 0 ? (
        <SectionCard title="Your numbers" contentClassName="px-0" className="pb-0">
          <ul className="-mt-4 divide-y">
            {list.map((number) => (
              <li key={number.id} className="flex flex-wrap items-center gap-2 px-4 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium">{number.displayPhoneNumber}</p>
                  <p className="truncate text-xs text-muted-foreground">
                    {number.providerMode === "simulator"
                      ? "Practice number: nothing is sent to WhatsApp"
                      : (number.verifiedName ?? "No display name yet")}
                  </p>
                  {number.account?.tokenExpiresAt ? (
                    <p className="text-xs text-muted-foreground">
                      Connect again before {new Date(number.account.tokenExpiresAt).toLocaleDateString()}, when Meta&apos;s permission ends.
                    </p>
                  ) : null}
                </div>
                {number.providerMode === "simulator" ? (
                  <Button variant="outline" size="sm" asChild>
                    <Link href="/whatsapp/test">Try it</Link>
                  </Button>
                ) : (
                  <StatusBadge tone={number.status === "CONNECTED" ? "green" : "amber"}>
                    {number.status === "CONNECTED" ? "Connected" : number.status.toLowerCase()}
                  </StatusBadge>
                )}
                {isAdmin ? (
                  <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => remove(number)}>
                    {spin(`remove:${number.id}`)}
                    Disconnect
                  </Button>
                ) : null}
                {number.providerMode !== "simulator" && number.status === "PENDING" && !number.onBusinessApp ? (
                  <form
                    className="w-full space-y-2 rounded-lg bg-muted/50 p-3"
                    onSubmit={(event) => activate(event, number)}
                  >
                    <p className="text-sm">
                      WhatsApp does not know this number yet. Choose a 6-digit PIN to activate it, and keep the PIN:
                      Meta asks for it if you ever move the number.
                    </p>
                    <div className="flex flex-wrap items-end gap-2">
                      <div className="space-y-1.5">
                        <Label htmlFor={`pin-${number.id}`}>6-digit PIN</Label>
                        <Input
                          id={`pin-${number.id}`}
                          type="password"
                          inputMode="numeric"
                          autoComplete="off"
                          pattern="[0-9]{6}"
                          title="Six digits"
                          maxLength={6}
                          required
                          className="w-32"
                          value={pins[number.id] ?? ""}
                          onChange={(event) => setPins({ ...pins, [number.id]: event.target.value })}
                          disabled={!isAdmin}
                        />
                      </div>
                      <Button type="submit" disabled={!isAdmin || busy !== null}>
                        {spin(`activate:${number.id}`)}
                        Activate
                      </Button>
                    </div>
                  </form>
                ) : null}
              </li>
            ))}
          </ul>
        </SectionCard>
      ) : (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3">
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-medium">Just looking?</span>{" "}
            <span className="text-muted-foreground">
              Add a practice number and try everything without a Meta account.
            </span>
          </p>
          <Button variant="outline" size="sm" disabled={!isAdmin || busy !== null} onClick={addPractice}>
            {spin("practice")}
            Add practice number
          </Button>
        </div>
      )}

      {canSignUp ? (
        <>
          <EmbeddedSignup
            setup={signup.data}
            again={live.length > 0}
            disabled={busy !== null}
            onConnected={() => {
              numbers.reload();
              webhook.reload();
              onboarding.reload();
            }}
          />
          <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-card px-4 py-3">
            <p className="min-w-0 flex-1 text-sm text-muted-foreground">Have your own Meta developer app?</p>
            <Button variant="outline" size="sm" aria-expanded={technical} onClick={() => setTechnical(!technical)}>
              {technical ? "Hide those steps" : "Use my own app instead"}
            </Button>
          </div>
        </>
      ) : null}

      {assisted && !technical ? (
        <WeDoThisNote
          title={live.length > 0 ? "We look after the connection" : "We connect your number for you"}
          body={
            live.length > 0
              ? "Want to change or add a number? Tell us, and we do it with you."
              : "There is nothing to set up on this page. The setup guide shows the few things we need from you."
          }
        >
          {live.length > 0 ? null : (
            <Button size="sm" asChild>
              <Link href="/setup">Open the setup guide</Link>
            </Button>
          )}
        </WeDoThisNote>
      ) : null}
      {assisted ? <FullStepsToggle open={technical} onToggle={() => setTechnical(!technical)} /> : null}

      {showSteps ? (
        <SectionCard
          title="Connect a real number"
          description={managed ? "Choose your number and switch on incoming messages." : "You need a free Meta developer account. Each step shows where to find what it asks for."}
          contentClassName="px-0"
          className="pb-0"
        >
          <div className="-mt-4">
            {managed ? null : (
              <SetupStep number={1} title="Create your Meta app and paste its keys" done={hasKeys}>
                <p className="text-sm text-muted-foreground">
                  You need two things from Meta. Open the steps for each one as you go.
                </p>
                <HowTo id="metaApp" />
                {keysForm}
              </SetupStep>
            )}

            <SetupStep number={managed ? 1 : 2} title="Choose your number" done={live.length > 0}>
              {canLookUp ? (
                <>
                  <p className="text-sm text-muted-foreground">
                    We ask Meta which numbers your access token can use. You do not need to copy an ID.
                  </p>
                  <Button disabled={!isAdmin || busy !== null} onClick={lookUp}>
                    {spin("lookup")}
                    Find my numbers
                  </Button>
                </>
              ) : (
                idForm
              )}
              {meta.accessTokenConfigured ? null : (
                <p className="text-xs text-muted-foreground">
                  {managed
                    ? "No access token yet. Add one under Advanced, or ask us to set it up."
                    : "Save your access token in step 1 first."}
                </p>
              )}
              {found?.problem ? (
                <p role="alert" className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-950">
                  <CircleAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
                  {found.problem}
                </p>
              ) : null}
              {found?.accounts.map((account) => (
                <div key={account.id} className="rounded-lg border">
                  <p className="border-b px-3 py-2 text-xs text-muted-foreground">
                    <span className="font-medium text-foreground">{account.name ?? "WhatsApp account"}</span> · ID {account.id}
                  </p>
                  {account.phoneNumbers.length === 0 ? (
                    <p className="px-3 py-2.5 text-sm text-muted-foreground">
                      No number in this account yet. Add one in Meta, then look again.
                    </p>
                  ) : (
                    <ul className="divide-y">
                      {account.phoneNumbers.map((number) => (
                        <li key={number.phoneNumberId} className="flex items-center gap-3 px-3 py-2.5">
                          <MessageCircle className="size-4 text-emerald-600" />
                          <span className="min-w-0 flex-1 text-sm">
                            <span className="block font-medium">{number.displayPhoneNumber ?? number.phoneNumberId}</span>
                            <span className="text-xs text-muted-foreground">{number.verifiedName}</span>
                          </span>
                          <Button size="sm" disabled={busy !== null} onClick={() => connect(number, account)}>
                            {spin(`connect:${number.phoneNumberId}`)}
                            {(found.connectedPhoneNumberIds ?? []).includes(number.phoneNumberId) ? "Reconnect" : "Connect"}
                          </Button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
              {canLookUp ? (
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Number not listed? Enter the account ID</summary>
                  <div className="mt-3 space-y-3">
                    {idForm}
                    <HowTo id="accountId" />
                  </div>
                </details>
              ) : null}
              {managed ? null : (
                <>
                  {canLookUp ? null : <HowTo id="accountId" />}
                  <HowTo id="realNumber" />
                </>
              )}
            </SetupStep>

            <SetupStep
              number={managed ? 2 : 3}
              title="Let Meta send messages here"
              done={Boolean(webhook.data?.lastLiveMessageAt)}
            >
              {managed ? null : webhookFields}
              {numberPicker("subscribe-number")}
              {receiving}
            </SetupStep>

            <SetupStep
              number={managed ? 3 : 4}
              title="Send your number a WhatsApp message"
              done={Boolean(webhook.data?.lastLiveMessageAt)}
            >
              <p className="text-sm text-muted-foreground">
                With a Meta test number, first add your own phone as a recipient in your Meta app, under Step 1. Try it out. Then
                message the test number from your phone.
              </p>
              {managed ? null : (
                <p className="text-sm text-muted-foreground">
                  If Meta&apos;s own test arrives but your message does not, publish your Meta app. For a real number, add a payment method in WhatsApp Manager. Meta includes 1,000 replies a month
                  per number, then charges, and stops delivering replies if there is no payment method.
                </p>
              )}
              {managed ? null : <HowTo id="publish" />}
              <p className="flex items-center gap-2 text-sm">
                {webhook.data?.lastLiveMessageAt ? (
                  <>
                    <CheckCircle2 className="size-4 text-emerald-600" />
                    Last message {formatRelative(webhook.data.lastLiveMessageAt)}
                  </>
                ) : (
                  <>
                    <Loader2 className="size-4 animate-spin text-muted-foreground" />
                    Waiting for the first message. This updates by itself.
                  </>
                )}
              </p>
            </SetupStep>
          </div>
        </SectionCard>
      ) : null}

      {/* Before we connect a number, a client has nothing to check here. */}
      {assisted && !technical && live.length === 0 ? null : (
        <>
          <SectionCard
            title="Something not working?"
            description="Checks your keys, number and incoming messages, and says what to fix."
            action={
              <Button size="sm" variant="outline" disabled={!isAdmin || busy !== null} onClick={check}>
                {spin("check")}
                Check connection
              </Button>
            }
          >
            {numberPicker("check-number")}
            {throughOurApp.length > 0 && !showSteps ? receiving : null}
            {checks ? <CheckList checks={checks} /> : null}
            {webhook.data ? (
              <p className="mt-1 text-sm text-muted-foreground">
                Last 24 hours: {webhook.data.events24h} received, {webhook.data.failed24h} failed.{" "}
                <Link href="/logs" className="font-medium text-primary hover:underline">
                  Open logs
                </Link>
              </p>
            ) : null}
          </SectionCard>

          <details className="rounded-xl border bg-card px-4 py-3">
            <summary className="cursor-pointer text-sm font-medium">Advanced</summary>
            <div className="mt-4 space-y-4">
              {managed ? (
                <div className="space-y-4 border-b pb-5">
                  <p className="text-sm text-muted-foreground">
                    Only if this account uses its own Meta app. Otherwise leave these empty.
                  </p>
                  {keysForm}
                  {webhookFields}
                </div>
              ) : null}
              <form
                className="flex flex-wrap items-end gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  saveMeta({ graphApiVersion: version }, "Version saved");
                }}
              >
                <div className="space-y-1.5">
                  <Label htmlFor="graph-version">Meta API version</Label>
                  <Input
                    id="graph-version"
                    className="w-32"
                    value={version ?? meta.graphApiVersion}
                    onChange={(event) => setVersion(event.target.value)}
                    disabled={!isAdmin}
                  />
                </div>
                <Button type="submit" variant="outline" disabled={!isAdmin || busy !== null || version === null}>
                  Save
                </Button>
              </form>
              {list.length > 0 && list.length === live.length ? (
                <Button variant="outline" size="sm" disabled={!isAdmin || busy !== null} onClick={addPractice}>
                  {spin("practice")}
                  Add a practice number
                </Button>
              ) : null}
            </div>
          </details>
        </>
      )}
    </div>
  );
}
