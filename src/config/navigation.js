import {
  BookOpen,
  Bot,
  ListChecks,
  CalendarCheck,
  Camera,
  House,
  Inbox,
  LayoutDashboard,
  Megaphone,
  Menu,
  MessageCircle,
  Plug,
  ScrollText,
  Settings,
  ShieldCheck,
  Users,
  Workflow,
} from "lucide-react";

/**
 * Primary navigation, grouped by what someone came to do: talk to customers,
 * run a channel, decide what is automatic, or look after the account.
 * `tour` marks the items the guided tour points at.
 */
export const NAV_GROUPS = Object.freeze([
  {
    label: "Work",
    items: [
      { label: "Dashboard", href: "/dashboard", icon: LayoutDashboard },
      { label: "Inbox", href: "/inbox", icon: Inbox, badge: "unread", tour: "inbox" },
      { label: "Bookings", href: "/bookings", icon: CalendarCheck },
      { label: "Contacts", href: "/contacts", icon: Users },
      { label: "Campaigns", href: "/campaigns", icon: Megaphone },
    ],
  },
  {
    label: "Channels",
    items: [
      { label: "WhatsApp", href: "/whatsapp", icon: MessageCircle, tour: "whatsapp" },
      { label: "Instagram", href: "/instagram", icon: Camera, tour: "instagram" },
    ],
  },
  {
    label: "Automation",
    items: [
      { label: "AI agents", href: "/ai-agents", icon: Bot, tour: "ai-agents" },
      { label: "Knowledge", href: "/knowledge", icon: BookOpen, tour: "knowledge" },
      { label: "Advanced rules", href: "/automations", icon: Workflow },
    ],
  },
  {
    label: "Account",
    items: [
      { label: "Integrations", href: "/integrations", icon: Plug },
      { label: "Logs", href: "/logs", icon: ScrollText },
      { label: "Settings", href: "/settings", icon: Settings },
    ],
  },
]);

/** Only for the people who run the whole service. The server checks this again. */
export const OPERATOR_GROUP = Object.freeze({
  label: "Our service",
  items: [{ label: "Admin", href: "/admin", icon: ShieldCheck, badge: "payments" }],
});

/** The bar at the bottom of a phone, and what is left for its last tab. */
const byHref = (href) => NAV_GROUPS.flatMap((group) => group.items).find((item) => item.href === href);
export const PHONE_TABS = Object.freeze([
  { ...byHref("/inbox"), label: "Chats", icon: MessageCircle },
  byHref("/bookings"),
  byHref("/contacts"),
  { ...byHref("/dashboard"), label: "Home", icon: House },
  { label: "More", href: "/more", icon: Menu, badge: "payments" },
]);
export const MORE_GROUPS = Object.freeze(
  NAV_GROUPS.map((group) => ({
    ...group,
    items: group.items.filter((item) => !PHONE_TABS.some((tab) => tab.href === item.href)),
  })),
);

export const NAV_ITEMS = Object.freeze(NAV_GROUPS.flatMap((group) => group.items));

/** Pages inside a section, so search can jump straight to them. */
export const SUB_PAGES = Object.freeze([
  { label: "Setup guide: where to get your keys", href: "/setup", icon: ListChecks },
  { label: "What can be booked", href: "/bookings/settings", icon: CalendarCheck },
  { label: "Connect WhatsApp", href: "/whatsapp/connection", icon: MessageCircle },
  { label: "WhatsApp auto-replies", href: "/whatsapp/replies", icon: MessageCircle },
  { label: "WhatsApp templates", href: "/whatsapp/templates", icon: MessageCircle },
  { label: "WhatsApp forms", href: "/whatsapp/forms", icon: MessageCircle },
  { label: "Send a test message", href: "/whatsapp/test", icon: MessageCircle },
  { label: "Connect Instagram", href: "/instagram/connection", icon: Camera },
  { label: "Instagram DM auto-replies", href: "/instagram/replies", icon: Camera },
  { label: "Instagram comment to DM", href: "/instagram/comments", icon: Camera },
  { label: "Instagram posts and insights", href: "/instagram/posts", icon: Camera },
  { label: "Team", href: "/settings/team", icon: Users },
  { label: "Plan, credits and payments", href: "/settings/billing", icon: Settings },
  { label: "AI provider and key", href: "/settings/ai", icon: Bot },
  { label: "API keys for developers", href: "/settings/developers", icon: Settings },
  { label: "Change password", href: "/settings/security", icon: Settings },
]);
