import { Camera, Headset, MessageCircle, Pause, Sparkles } from "lucide-react";
import { cn } from "cn";
import { acuityOf } from "@/lib/acuity";
import { formatChatTime, personName } from "@/lib/format";
import { PersonAvatar } from "@/components/ui";

const WHO = {
  ai: { icon: Sparkles, label: "The AI answers" },
  human: { icon: Headset, label: "A person answers" },
  paused: { icon: Pause, label: "Paused" },
};

/** A chat as phones show it: who, when, the last words, and what is unread. */
export function PhoneChatRow({ conversation, onOpen }) {
  const { icon: Who, label } = WHO[conversation.mode] ?? WHO.ai;
  const Channel = conversation.channel === "instagram" ? Camera : MessageCircle;
  const needsYou = acuityOf(conversation).level === 1;
  const unread = conversation.unreadCount > 0;
  return (
    <button
      type="button"
      onClick={() => onOpen(conversation.id)}
      className="flex w-full items-center gap-3 pl-4 text-left active:bg-muted"
    >
      <span className="relative shrink-0">
        <PersonAvatar name={personName(conversation.contact)} className="size-12" />
        <span className="absolute -right-0.5 -bottom-0.5 grid size-5 place-items-center rounded-full border-2 border-background bg-muted text-muted-foreground">
          <Channel className="size-3" aria-hidden />
          <span className="sr-only">{conversation.channel === "instagram" ? "Instagram" : "WhatsApp"}</span>
        </span>
      </span>
      <span className="min-w-0 flex-1 border-b py-3.5 pr-4">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-base font-semibold">{personName(conversation.contact)}</span>
          <span
            className={cn("shrink-0 text-xs tabular-nums", unread ? "font-semibold text-primary" : "text-muted-foreground")}
          >
            {formatChatTime(conversation.lastMessageAt)}
          </span>
        </span>
        <span className="mt-0.5 flex h-5 items-center gap-2 text-sm text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">
            {needsYou ? <span className="font-semibold text-rose-700 dark:text-rose-300">Needs you · </span> : null}
            {conversation.lastMessagePreview || "No messages yet"}
          </span>
          <Who className="size-4 shrink-0" aria-hidden />
          <span className="sr-only">{label}</span>
          {unread ? (
            <span className="grid h-5 min-w-5 shrink-0 place-items-center rounded-full bg-primary px-1.5 text-xs font-semibold text-primary-foreground tabular-nums">
              {conversation.unreadCount}
              <span className="sr-only"> unread</span>
            </span>
          ) : null}
        </span>
      </span>
    </button>
  );
}
