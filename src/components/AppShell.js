"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ChevronsUpDown,
  CircleHelp,
  Compass,
  LifeBuoy,
  ListChecks,
  LogOut,
  MessageCircle,
  Search,
  Settings as SettingsIcon,
  UserRound,
} from "lucide-react";
import { NAV_GROUPS, NAV_ITEMS, OPERATOR_GROUP, PHONE_TABS, SUB_PAGES } from "@/config/navigation";
import { OPERATOR } from "@/config/operator";
import { api } from "@/lib/api";
import { useAuth } from "@/components/AuthProvider";
import { startPush } from "@/lib/push";
import { useWaiting } from "@/lib/useWaiting";
import { usePaymentsWaiting } from "@/lib/usePaymentsWaiting";
import { Notifications, attentionItems } from "@/components/Notifications";
import { Tour } from "@/components/onboarding/Tour";
import { VerifyEmailNotice } from "@/components/VerifyEmailNotice";
import { PersonAvatar } from "@/components/ui";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Separator } from "@/components/ui/separator";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";

/**
 * The desk frame: a quiet sidebar for the sections, a sticky top bar for search,
 * channel health and the signed-in operator. Search is a real command palette.
 */

const HEALTH_TONE = {
  ok: "bg-emerald-500",
  warn: "bg-amber-500",
  bad: "bg-rose-500",
  idle: "bg-zinc-300",
};

const CHANNEL_NAMES = { whatsapp: "WhatsApp", instagram: "Instagram" };

function initials(name = "") {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || "OP"
  );
}

/** On a phone the menu covers the page, so choosing something has to put it away. */
function CloseMenuOnNavigate({ pathname }) {
  const { setOpenMobile } = useSidebar();
  useEffect(() => setOpenMobile(false), [pathname, setOpenMobile]);
  return null;
}

export default function AppShell({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, organization, signOut } = useAuth();
  const [channels, setChannels] = useState(null);
  const [commandOpen, setCommandOpen] = useState(false);
  const [tourOpen, setTourOpen] = useState(false);
  const tourWanted = useRef(false);

  useEffect(() => {
    let active = true;
    api
      .get("/api/channels")
      .then((data) => active && setChannels(data))
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [pathname]);

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        setCommandOpen((value) => !value);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // Notifications on this device, and opening the chat of one that was tapped.
  useEffect(() => {
    if (!user?.id) return undefined;
    startPush(user.id);
    const onMessage = ({ data }) => {
      if (data?.type === "open" && /^\/(?!\/)/.test(data.path)) router.push(data.path);
    };
    navigator.serviceWorker?.addEventListener("message", onMessage);
    return () => navigator.serviceWorker?.removeEventListener("message", onMessage);
  }, [user?.id, router]);

  // Show a new business around once. Anyone already set up is left alone.
  const tourKey = user?.id ? `tour:${user.id}` : null;
  useEffect(() => {
    if (!tourKey || localStorage.getItem(tourKey)) return undefined;
    // The setup guide is a first look of its own, and offers the tour itself.
    if (window.location.pathname === "/setup") {
      localStorage.setItem(tourKey, "seen");
      return undefined;
    }
    let active = true;
    api
      .get("/api/organizations/onboarding")
      .then(({ dismissed, steps }) => {
        if (active && !dismissed && !steps.some((step) => step.done)) setTourOpen(true);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [tourKey]);

  useEffect(() => {
    const start = () => setTourOpen(true);
    window.addEventListener("start-tour", start);
    return () => window.removeEventListener("start-tour", start);
  }, []);

  const closeTour = () => {
    if (tourKey) localStorage.setItem(tourKey, "seen");
    setTourOpen(false);
  };

  const navGroups = user?.isOperator ? [...NAV_GROUPS, OPERATOR_GROUP] : NAV_GROUPS;
  const isCurrent = (href) => pathname === href || pathname.startsWith(`${href}/`);
  const paymentsWaiting = usePaymentsWaiting();
  const waiting = useWaiting();
  const badges = { unread: waiting.unread ?? 0, payments: paymentsWaiting };

  const tab = PHONE_TABS.find((item) => item.href === pathname);

  const health = (() => {
    if (!channels) return { tone: "idle", text: "Checking channels" };
    const live = Object.entries(CHANNEL_NAMES).filter(([key]) => channels[key].live);
    if (attentionItems(channels).some((item) => item.href.endsWith("/connection"))) {
      return { tone: "bad", text: "Reconnect needed" };
    }
    if (live.length) return { tone: "ok", text: `${live.map(([, name]) => name).join(" and ")} live` };
    return channels.whatsapp.connected
      ? { tone: "warn", text: "Practice number only" }
      : { tone: "idle", text: "Nothing connected" };
  })();

  const go = (href) => {
    setCommandOpen(false);
    router.push(href);
  };

  const handleSignOut = () => {
    signOut();
    router.replace("/login");
  };

  return (
    <SidebarProvider>
      <CloseMenuOnNavigate pathname={pathname} />
      <a
        href="#desk"
        className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-md focus:bg-background focus:px-3 focus:py-2 focus:text-sm focus:ring-1 focus:ring-ring"
      >
        Skip to content
      </a>

      <Sidebar collapsible="icon" variant="inset">
        <SidebarHeader>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="lg" asChild>
                <Link href="/dashboard" className="data-[active=true]:bg-transparent">
                  <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary text-primary-foreground">
                    <MessageCircle className="size-4" />
                  </span>
                  <span className="grid min-w-0 flex-1 leading-tight">
                    <span className="truncate text-sm font-semibold">WhatsApp Agent</span>
                    <span className="truncate text-xs text-muted-foreground">
                      {organization?.name ?? "Operator desk"}
                    </span>
                  </span>
                </Link>
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarHeader>

        <SidebarContent>
          {navGroups.map((group) => (
            <SidebarGroup key={group.label}>
              <SidebarGroupLabel>{group.label}</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    const active = isCurrent(item.href);
                    return (
                      <SidebarMenuItem key={item.href}>
                        <SidebarMenuButton asChild isActive={active} tooltip={item.label}>
                          <Link href={item.href} data-tour={item.tour}>
                            <Icon />
                            <span>{item.label}</span>
                          </Link>
                        </SidebarMenuButton>
                        {badges[item.badge] > 0 ? (
                          <SidebarMenuBadge className="bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300">
                            {badges[item.badge]}
                          </SidebarMenuBadge>
                        ) : null}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>

        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <SidebarMenuButton size="lg" className="data-[state=open]:bg-sidebar-accent">
                    <Avatar className="size-8 rounded-lg">
                      <AvatarFallback className="rounded-lg bg-primary/10 text-xs font-semibold text-primary">
                        {initials(user?.name)}
                      </AvatarFallback>
                    </Avatar>
                    <span className="grid min-w-0 flex-1 leading-tight">
                      <span className="truncate text-sm font-medium">{user?.name ?? "Operator"}</span>
                      <span className="truncate text-xs text-muted-foreground capitalize">
                        {user?.role?.toLowerCase() ?? "agent"}
                      </span>
                    </span>
                    <ChevronsUpDown className="ml-auto size-4" />
                  </SidebarMenuButton>
                </DropdownMenuTrigger>
                <DropdownMenuContent side="right" align="end" className="w-56">
                  <DropdownMenuLabel className="font-normal">
                    <span className="block text-sm font-medium">{user?.name}</span>
                    <span className="block text-xs text-muted-foreground">{user?.email}</span>
                  </DropdownMenuLabel>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => go("/settings")}>
                    <SettingsIcon />
                    Settings
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={handleSignOut}>
                    <LogOut />
                    Sign out
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>

      <SidebarInset id="desk" className="min-w-0">
        <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center gap-2 border-b bg-background/80 px-3 backdrop-blur-sm max-md:box-content max-md:border-0 max-md:pt-[env(safe-area-inset-top)] md:px-4">
          <SidebarTrigger className="-ml-1 max-md:hidden" />
          <Separator orientation="vertical" className="mr-1 h-5 max-md:hidden" />

          {/* An installed app has no browser buttons, so pages behind a tab bring their own way back. */}
          {tab ? (
            <span className="min-w-0 truncate pl-1 text-xl font-bold tracking-tight md:hidden">
              {tab.href === "/inbox" ? <h1>Chats</h1> : (organization?.name ?? "WhatsApp Agent")}
            </span>
          ) : (
            <Button
              variant="ghost"
              size="icon-lg"
              className="md:hidden"
              aria-label="Back"
              onClick={() => (window.history.length > 1 ? router.back() : router.push("/more"))}
            >
              <ArrowLeft className="size-5" />
            </Button>
          )}

          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="group hidden h-8 w-full max-w-xs items-center gap-2 rounded-lg border bg-card px-3 text-sm text-muted-foreground transition-colors hover:text-foreground sm:flex"
          >
            <Search className="size-4" />
            <span>Search…</span>
            <kbd className="ml-auto rounded border bg-background px-1.5 font-sans text-[11px] font-medium text-muted-foreground">
              ⌘K
            </kbd>
          </button>

          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              className="sm:hidden"
              aria-label="Search"
              onClick={() => setCommandOpen(true)}
            >
              <Search />
            </Button>
            <span className="hidden items-center gap-2 rounded-full border bg-card px-2.5 py-1 text-xs font-medium text-muted-foreground sm:inline-flex">
              <span className={`size-2 rounded-full ${HEALTH_TONE[health.tone]}`} />
              {health.text}
            </span>

            <Notifications channels={channels} waiting={waiting} paymentsWaiting={paymentsWaiting} />

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="max-md:hidden" aria-label="Help">
                  <CircleHelp />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                className="w-52"
                // An open menu holds the focus, so the tour starts once it has closed.
                onCloseAutoFocus={(event) => {
                  if (!tourWanted.current) return;
                  tourWanted.current = false;
                  event.preventDefault();
                  setTourOpen(true);
                }}
              >
                {organization?.accountType === "managed" ? null : (
                  <DropdownMenuItem onSelect={() => go("/setup")}>
                    <ListChecks />
                    Setup guide
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onSelect={() => {
                    tourWanted.current = true;
                  }}
                >
                  <Compass />
                  Take the tour
                </DropdownMenuItem>
                <DropdownMenuItem asChild>
                  <a href={`mailto:${OPERATOR.email}`}>
                    <LifeBuoy />
                    Email support
                  </a>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="rounded-full max-md:hidden" aria-label="Account">
                  <PersonAvatar name={user?.name} className="size-8" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuLabel className="font-normal">
                  <span className="block text-sm font-medium">{user?.name}</span>
                  <span className="block text-xs text-muted-foreground">{user?.email}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => go("/settings")}>
                  <UserRound />
                  Profile & settings
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={handleSignOut}>
                  <LogOut />
                  Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <div className="flex flex-1 flex-col gap-5 p-4 max-md:pt-2 max-md:pb-[calc(5rem+env(safe-area-inset-bottom))] md:p-6">
          <VerifyEmailNotice />
          {children}
        </div>
      </SidebarInset>

      <nav
        aria-label="Main"
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden [@media(max-height:450px)]:hidden"
      >
        <ul className="mx-auto flex max-w-lg">
          {PHONE_TABS.map(({ href, label, icon: Icon, badge, tour }) => {
            // Everything without a tab of its own is found under More.
            const current = href === "/more" ? !PHONE_TABS.some((item) => item.href !== href && isCurrent(item.href)) : isCurrent(href);
            return (
              <li key={href} className="flex-1">
                <Link
                  href={href}
                  data-tour={tour}
                  aria-current={current ? "page" : undefined}
                  className={`flex h-15 flex-col items-center justify-center gap-1 text-xs ${
                    current ? "font-semibold text-foreground" : "font-medium text-muted-foreground"
                  }`}
                >
                  <span
                    className={`relative grid h-7 w-14 place-items-center rounded-full ${
                      current ? "bg-primary/12 text-primary" : ""
                    }`}
                  >
                    <Icon className="size-5" />
                    {badges[badge] > 0 ? (
                      <span className="absolute -top-1 left-8 grid h-4.5 min-w-4.5 place-items-center rounded-full bg-primary px-1 text-[11px] font-semibold text-primary-foreground tabular-nums">
                        {badges[badge] > 99 ? "99+" : badges[badge]}
                      </span>
                    ) : null}
                  </span>
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <CommandDialog open={commandOpen} onOpenChange={setCommandOpen}>
        <CommandInput placeholder="Jump to a page…" />
        <CommandList>
          <CommandEmpty>No matching page.</CommandEmpty>
          <CommandGroup heading="Pages">
            {[...NAV_ITEMS, ...(user?.isOperator ? OPERATOR_GROUP.items : []), ...SUB_PAGES].map((item) => {
              const Icon = item.icon;
              return (
                <CommandItem key={item.href} value={item.label} onSelect={() => go(item.href)}>
                  <Icon />
                  <span>{item.label}</span>
                </CommandItem>
              );
            })}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading="Account">
            <CommandItem value="Sign out" onSelect={handleSignOut}>
              <LogOut />
              <span>Sign out</span>
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>

      {tourOpen ? <Tour onClose={closeTour} /> : null}
    </SidebarProvider>
  );
}
