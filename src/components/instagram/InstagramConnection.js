"use client";

import { useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { weSetUp } from "@/config/accountTypes";
import { api } from "@/lib/api";
import { formatRelative } from "@/lib/format";
import { useResource } from "@/lib/useResource";
import { useAuth } from "@/components/AuthProvider";
import { CopyField } from "@/components/CopyField";
import { SecretField } from "@/components/SecretField";
import { HowTo } from "@/components/setup/HowTo";
import { FullStepsToggle, WeDoThisNote } from "@/components/setup/WeDoThis";
import { SetupStep } from "@/components/SetupStep";
import { ErrorAlert, LoadingRows, SectionCard, StatusBadge } from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const STATUS = {
  connected: { tone: "green", label: "Connected" },
  reconnect_required: { tone: "amber", label: "Connect again" },
  disconnected: { tone: "zinc", label: "Disconnected" },
};

const randomToken = () => crypto.randomUUID().replaceAll("-", "");

/** Connect an Instagram Business or Creator account, through your own Meta app if you bring one. */
export function InstagramConnection() {
  const { isAdmin } = useAuth();
  const accounts = useResource("/api/instagram/accounts");
  const settings = useResource("/api/settings");
  const onboarding = useResource("/api/organizations/onboarding");
  const [technical, setTechnical] = useState(false);
  const [app, setApp] = useState({});
  const [newToken, setNewToken] = useState("");
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);

  if (accounts.error || settings.error) return <ErrorAlert error={accounts.error ?? settings.error} />;
  if (!accounts.data || !settings.data || (!onboarding.data && !onboarding.error)) return <LoadingRows rows={4} />;

  const { instagram, accountType } = settings.data;
  const managed = accountType === "managed";
  const assisted = weSetUp(onboarding.data);
  const { configured, redirectUri, callbackUrl } = accounts.data;
  const list = accounts.data.accounts;
  const connected = list.some((account) => account.status === "connected");
  const spin = (name) => (busy === name ? <Loader2 className="animate-spin" /> : null);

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

  const connect = () =>
    run("connect", async () => {
      const { url } = await api.post("/api/instagram/connect", {});
      window.location.assign(url);
    });

  const saveApp = (event) => {
    event.preventDefault();
    run("app", async () => {
      // A blank field means "keep it"; sending it would erase the value.
      const filled = Object.entries(app).filter(([, value]) => value.trim());
      await api.patch("/api/settings", { instagram: Object.fromEntries(filled) });
      setApp({});
      toast.success("App details saved");
      settings.reload();
      accounts.reload();
    });
  };

  const makeToken = () =>
    run("token", async () => {
      const token = randomToken();
      await api.patch("/api/settings", { instagram: { verifyToken: token } });
      setNewToken(token);
      settings.reload();
    });

  const disconnect = (account) => {
    if (!window.confirm(`Disconnect @${account.username}? Messages and comments stop arriving here. Your chats stay.`)) return;
    run(account.id, async () => {
      await api.del(`/api/instagram/accounts/${account.id}`);
      toast.success("Account disconnected");
      accounts.reload();
    });
  };

  const connectButton = (
    <Button disabled={!isAdmin || busy !== null || !configured} onClick={connect}>
      {spin("connect")}
      {list.length ? "Connect again or add another" : "Connect Instagram"}
    </Button>
  );

  return (
    <div className="max-w-3xl space-y-5">
      <ErrorAlert error={error} />
      {isAdmin ? null : (
        <p className="text-sm text-muted-foreground">Only owners and admins can change the connection.</p>
      )}

      {list.length > 0 ? (
        <SectionCard title="Your accounts" contentClassName="px-0" className="pb-0">
          <ul className="-mt-4 divide-y">
            {list.map((account) => (
              <li key={account.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">@{account.username}</span>
                  <span className="text-xs text-muted-foreground">
                    {account.lastEventAt
                      ? `Last activity ${formatRelative(account.lastEventAt)}`
                      : "No messages received yet"}
                  </span>
                </span>
                <StatusBadge tone={STATUS[account.status]?.tone}>
                  {STATUS[account.status]?.label ?? account.status}
                </StatusBadge>
                {isAdmin && account.status !== "disconnected" ? (
                  <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => disconnect(account)}>
                    {spin(account.id)}
                    Disconnect
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
          {managed ? <div className="border-t px-4 py-3">{connectButton}</div> : null}
        </SectionCard>
      ) : null}

      {managed && list.length === 0 ? (
        <SectionCard
          title="Connect your account"
          description="Instagram will ask you to approve access. You need a Business or Creator account."
        >
          {connectButton}
        </SectionCard>
      ) : null}

      {assisted && !technical ? (
        <WeDoThisNote
          title={connected ? "We look after the connection" : "We connect Instagram for you"}
          body={
            connected
              ? "Want to change something? Tell us, and we do it with you."
              : "Tell us if you want Instagram too. You need a Business or Creator account, which is free."
          }
        >
          {configured && !connected ? connectButton : null}
        </WeDoThisNote>
      ) : null}
      {assisted ? <FullStepsToggle open={technical} onToggle={() => setTechnical(!technical)} /> : null}

      {managed || (assisted && !technical) ? null : (
        <SectionCard
          title="Connect with your own Meta app"
          description="You need a free Meta developer account and an Instagram Business or Creator account."
          contentClassName="px-0"
          className="pb-0"
        >
          <div className="-mt-4">
            <SetupStep number={1} title="Set up your Meta app" done={Boolean(configured && instagram.stored.verifyToken)}>
              <HowTo id="instagramAccount" />
              <p className="text-sm text-muted-foreground">Your Meta app needs these three values from here.</p>
              <CopyField label="Redirect address" value={redirectUri} hint="Facebook Login for Business → Settings → Valid OAuth Redirect URIs" />
              <CopyField label="Callback URL" value={callbackUrl} hint="Webhook settings for Instagram" />
              {newToken ? (
                <CopyField label="Verify token" value={newToken} hint="Copy it now. It is saved here but not shown again." />
              ) : (
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!isAdmin || busy !== null}
                    onClick={() => {
                      const replace =
                        !instagram.stored.verifyToken ||
                        window.confirm("Make a new verify token? You will need to paste it into Meta again.");
                      if (replace) makeToken();
                    }}
                  >
                    {spin("token")}
                    {instagram.stored.verifyToken ? "Make a new verify token" : "Make a verify token"}
                  </Button>
                  {instagram.stored.verifyToken ? <StatusBadge tone="green">Saved</StatusBadge> : null}
                </div>
              )}
              <HowTo id="instagramApp" />
            </SetupStep>

            <SetupStep number={2} title="Paste your app's details" done={configured}>
              <HowTo id="instagramConfig" />
              <form className="space-y-4" onSubmit={saveApp}>
                <div className="grid gap-4 sm:grid-cols-2">
                  {[
                    ["appId", "App ID", "App settings → Basic"],
                    ["configId", "Configuration ID", "Facebook Login for Business → Configurations"],
                  ].map(([key, label, hint]) => (
                    <div key={key} className="space-y-1.5">
                      <Label htmlFor={`ig-${key}`}>{label}</Label>
                      <Input
                        id={`ig-${key}`}
                        inputMode="numeric"
                        value={app[key] ?? instagram[key]}
                        onChange={(event) => setApp({ ...app, [key]: event.target.value })}
                        disabled={!isAdmin}
                      />
                      <p className="text-xs text-muted-foreground">{hint}</p>
                    </div>
                  ))}
                </div>
                <SecretField
                  id="ig-secret"
                  label="App secret"
                  stored={instagram.stored.appSecret}
                  value={app.appSecret}
                  onChange={(appSecret) => setApp({ ...app, appSecret })}
                  disabled={!isAdmin}
                  hint="App settings → Basic"
                />
                <Button
                  type="submit"
                  size="sm"
                  disabled={!isAdmin || busy !== null || !Object.values(app).some((value) => value.trim())}
                >
                  {spin("app")}
                  Save app details
                </Button>
              </form>
            </SetupStep>

            <SetupStep number={3} title="Connect your account" done={connected}>
              <p className="text-sm text-muted-foreground">
                Instagram asks you to approve access, then brings you back here. Connect an account that belongs
                to someone with a role in your Meta app.
              </p>
              <p className="text-sm text-muted-foreground">
                Set the app to Live in Meta, or messages do not arrive. For comments, Meta also asks for Advanced
                Access, which needs its App Review. Start with direct messages.
              </p>
              <HowTo id="publish" />
              {connectButton}
              {configured ? null : (
                <p className="text-xs text-muted-foreground">Finish step 2 first.</p>
              )}
            </SetupStep>
          </div>
        </SectionCard>
      )}
    </div>
  );
}
