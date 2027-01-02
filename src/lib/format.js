/** Display formatting shared by the desk's screens. */

export function formatTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
}

export function formatDateTime(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString([], {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatDay(value) {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const today = new Date();
  if (date.toDateString() === today.toDateString()) return "Today";
  const yesterday = new Date(today.getTime() - 86400000);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "2-digit" });
}

/** The last day something is paid for. It is saved as the end of that day in UTC. */
export function formatPaidUntil(value) {
  return value ? new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—";
}

/** A day that must not be misread, such as when a payment is due: "31 Jan 2027". */
export function formatDate(value) {
  if (!value) return "—";
  return new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

export function formatRelative(value) {
  if (!value) return "—";
  const minutes = (Date.now() - new Date(value).getTime()) / 60000;
  if (!Number.isFinite(minutes)) return "—";
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${Math.round(minutes)} min ago`;
  const hours = minutes / 60;
  if (hours < 24) return `${Math.round(hours)} h ago`;
  const days = hours / 24;
  if (days < 30) return `${Math.round(days)} d ago`;
  const date = new Date(value);
  const thisYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString([], { day: "numeric", month: "short", ...(thisYear ? {} : { year: "numeric" }) });
}

export function titleCase(value) {
  if (!value) return "";
  const text = String(value);
  // Codes such as MESSAGE_RECEIVED should read as words, not as shouting.
  return (text === text.toUpperCase() ? text.toLowerCase() : text)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (character) => character.toUpperCase());
}

/** plural(1, "rule") is "1 rule"; plural(3, "reply", "replies") is "3 replies". */
export function plural(count, one, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

export function personName(contact) {
  if (!contact) return "Unknown contact";
  return contact.name || contact.profileName || contact.waId || "Unknown contact";
}

export function phoneOf(contact) {
  if (!contact) return "—";
  return contact.phone || contact.waId || (contact.instagramId ? "Instagram" : "Number hidden");
}

/** "AI" / "Human" / "Paused" — the responder, never a status. */
export function modeLabel(mode) {
  if (mode === "human") return "Human";
  if (mode === "paused") return "Paused";
  return "AI";
}

/** When a chat last moved, the way chat lists show it: a time, a weekday, or a date. */
export function formatChatTime(value) {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) return "";
  const midnight = new Date().setHours(0, 0, 0, 0);
  const days = Math.ceil((midnight - date.getTime()) / 86400000);
  if (days <= 0) return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  if (days === 1) return "Yesterday";
  if (days < 7) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { day: "numeric", month: "short" });
}

export function formatFileSize(bytes) {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
