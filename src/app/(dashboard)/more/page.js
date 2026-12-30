"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, LifeBuoy, ListChecks, LogOut } from "lucide-react";
import { MORE_GROUPS, OPERATOR_GROUP } from "@/config/navigation";
import { OPERATOR } from "@/config/operator";
import { useAuth } from "@/components/AuthProvider";
import { InstallApp, NotificationSwitch } from "@/components/DeviceAlerts";
import { PersonAvatar } from "@/components/ui";

/** On a phone, everything the bottom bar has no room for. */

const ROW = "flex min-h-13 w-full items-center gap-4 px-4 py-3 text-left text-[15px] active:bg-muted";

function Group({ label, children }) {
  return (
    <section aria-label={label} className="overflow-hidden rounded-xl bg-card">
      {children}
    </section>
  );
}

export default function MorePage() {
  const router = useRouter();
  const { user, organization, signOut } = useAuth();
  const groups = user?.isOperator ? [...MORE_GROUPS, OPERATOR_GROUP] : MORE_GROUPS;
  return (
    <div className="mx-auto w-full max-w-xl space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">More</h1>
      <Group label="You">
        <Link href="/settings/security" className={ROW}>
          <PersonAvatar name={user?.name} className="size-13 text-base" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-base font-semibold">{user?.name ?? user?.email}</span>
            <span className="block truncate text-sm text-muted-foreground">{organization?.name}</span>
          </span>
          <ChevronRight className="size-4 text-muted-foreground" />
        </Link>
      </Group>

      <Group label="This phone">
        <div className="divide-y *:px-4 *:py-4">
          <NotificationSwitch />
          <InstallApp />
        </div>
      </Group>

      {groups.map((group) => (
        <Group key={group.label} label={group.label}>
          <ul>
            {group.items.map(({ href, label, icon: Icon }) => (
              <li key={href}>
                <Link href={href} className={ROW}>
                  <Icon className="size-5 text-muted-foreground" />
                  <span className="flex-1">{label}</span>
                  <ChevronRight className="size-4 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </Group>
      ))}

      <Group label="Help">
        {organization?.accountType === "managed" ? null : (
          <Link href="/setup" className={ROW}>
            <ListChecks className="size-5 text-muted-foreground" />
            <span className="flex-1">Setup guide</span>
            <ChevronRight className="size-4 text-muted-foreground" />
          </Link>
        )}
        <a href={`mailto:${OPERATOR.email}`} className={ROW}>
          <LifeBuoy className="size-5 text-muted-foreground" />
          Email support
        </a>
        <button
          type="button"
          className={`${ROW} text-destructive`}
          onClick={() => {
            signOut();
            router.replace("/login");
          }}
        >
          <LogOut className="size-5" />
          Sign out
        </button>
      </Group>
    </div>
  );
}
