"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  AtSign,
  Bot,
  Check,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  Clock,
  Headset,
  Inbox as InboxIcon,
  LayoutTemplate,
  MapPin,
  MessageCircle,
  Phone,
  Send,
  Paperclip,
  FileText,
  RefreshCw,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { ACCEPTED_FILES, prepareAttachment } from "@/lib/attachments";
import { useResource } from "@/lib/useResource";
import { cn } from "cn";
import { useIsMobile } from "@/hooks/use-mobile";
import { ACUITY, acuityOf, countByAcuity, formatShortAge, newestFirst, rankConversations } from "@/lib/acuity";
import { formatRelative, formatDay, personName, phoneOf, titleCase } from "@/lib/format";
import { useAuth } from "@/components/AuthProvider";
import { FilePreview } from "@/components/inbox/FilePreview";
import { PhoneChatRow } from "@/components/inbox/PhoneChatRow";
import {
  EmptyState,
  ErrorAlert,
  ModePill,
  PersonAvatar,
  PriorityBadge,
  StatusBadge,
} from "@/components/ui";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * The inbox: the ranked queue on the left, the live thread in the middle, and the
 * customer on the right. Ranking is acuity-first, then longest-waiting.
 *
 * A phone works like a messaging app instead: a list with the newest on top, each
 * chat on a screen of its own, and the customer behind their name.
 */

const NO_MESSAGES = [];
const LIST_STEP = 100;
const THREAD_STEP = 80;
const CAPTION_MAX = 1024; // WhatsApp's own limit
const MOST = 500; // the API returns no more than this in one go

function useDebounced(value, delayMs = 300) {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return settled;
}

/** An iPhone lays its keyboard over the page, so a full-screen chat has to shrink itself. */
function useFitAboveKeyboard(ref, on) {
  useEffect(() => {
    const view = window.visualViewport;
    const element = ref.current;
    if (!on || !view || !element) return undefined;
    const fit = () => {
      if (view.scale > 1.01) return; // zoomed in by hand
      element.style.top = `${view.offsetTop}px`;
      element.style.height = `${view.height}px`;
    };
    fit();
    view.addEventListener("resize", fit);
    view.addEventListener("scroll", fit);
    return () => {
      view.removeEventListener("resize", fit);
      view.removeEventListener("scroll", fit);
      element.style.top = "";
      element.style.height = "";
    };
  }, [ref, on]);
}

/** The line under the name on a phone. It promises an AI answer only when one can come. */
function whoHasIt(chat, overview) {
  if (chat.mode === "human") return chat.variables?.handoff ? "Waiting for your team" : "Your team is answering";
  if (chat.mode === "paused") return "Paused";
  const ai = overview?.ai;
  const on = ai?.ready && ai.activeAgent && !ai.waiting && overview[chat.channel]?.switches.ai;
  return on ? "The AI is answering" : phoneOf(chat.contact);
}

const LEVELS = [1, 2, 3, 4];
const LEVEL_LABEL = { 1: "Urgent", 2: "Waiting", 3: "AI", 4: "Closed" };

/** Say plainly whether the AI will answer this chat, and how to change that. */
function WhoAnswers({ mode, handoff, channel, overview, busy, onMode }) {
  const state = overview?.[channel];
  const change = (label, next) => (
    <button
      type="button"
      disabled={busy}
      onClick={() => onMode(next)}
      className="ml-auto shrink-0 font-semibold underline underline-offset-2"
    >
      {label}
    </button>
  );
  const fix = (label, href) => (
    <Link href={href} className="ml-auto shrink-0 font-semibold underline underline-offset-2">
      {label}
    </Link>
  );

  let text = "The AI answers this chat. If you reply, it stops and you take over.";
  let action = change("Take over", "human");
  let quiet = true;
  if (mode === "human") {
    text = handoff
      ? `This chat needs you: ${handoff.reason}. The AI has stepped aside, so please reply.`
      : "The AI is quiet in this chat because a person has it.";
    action = change("Let the AI answer again", "ai");
  } else if (mode === "paused") {
    text = "This chat is paused, so nobody answers automatically.";
    action = change("Let the AI answer again", "ai");
  } else if (state && !state.switches.ai) {
    text = "AI replies are switched off for this channel.";
    action = fix("Go to the switch", `/${channel}`);
  } else if (overview?.ai.waiting) {
    text = "The AI cannot answer yet: we still have to switch it on for you.";
    action = null;
  } else if (overview && !overview.ai.ready) {
    text = "The AI cannot answer yet: it has no key.";
    action = fix("Add a key", "/settings/ai");
  } else if (overview && !overview.ai.activeAgent) {
    text = "No AI agent is active.";
    action = fix("Choose an agent", "/ai-agents");
  } else {
    quiet = false;
  }

  return (
    <div
      className={`flex items-center gap-2 border-b px-4 py-2 text-xs font-medium ${
        quiet
          ? "bg-amber-50 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"
          : "bg-indigo-50 text-indigo-800 dark:bg-indigo-500/10 dark:text-indigo-300"
      }`}
    >
      {quiet ? <Headset className="size-3.5 shrink-0" /> : <Sparkles className="size-3.5 shrink-0" />}
      <span className="min-w-0">{text}</span>
      {action}
    </div>
  );
}

export default function InboxPage() {
  return (
    <Suspense>
      <Inbox />
    </Suspense>
  );
}

function Inbox() {
  const { user } = useAuth();
  const params = useSearchParams();
  const linkedChat = params.get("chat");
  const infoOpen = params.get("info") === "1";
  const narrow = useIsMobile();

  const [level, setLevel] = useState(null);
  const [mine, setMine] = useState(false);
  const [search, setSearch] = useState("");
  const [selectedId, setSelectedId] = useState(linkedChat);
  const [followed, setFollowed] = useState(linkedChat);
  const [detail, setDetail] = useState(null);
  const [messages, setMessages] = useState([]);
  const [messagesFor, setMessagesFor] = useState(null);
  const [drafts, setDrafts] = useState({}); // one per chat, so a reply cannot follow you into another
  const [listLimit, setListLimit] = useState(LIST_STEP);
  const [threadLimit, setThreadLimit] = useState(THREAD_STEP);
  const [attachment, setAttachment] = useState(null);
  const [templates, setTemplates] = useState([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [templatesError, setTemplatesError] = useState(null);
  const pendingSend = useRef(null);
  const filePicker = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  // Apart from `error`: the thread reloads every few seconds and may clear only its own.
  const [threadError, setThreadError] = useState(null);
  const threadRef = useRef(null);
  const stickToBottom = useRef(true);
  const openChat = useRef(null);
  const chatRef = useRef(null);

  // An alert opened while the inbox is already on screen only changes the address.
  if (linkedChat !== followed) {
    setFollowed(linkedChat);
    if (linkedChat && linkedChat !== selectedId) switchTo(linkedChat);
    // The phone's own Back button leaves the chat, not the inbox.
    if (!linkedChat && narrow) switchTo(null);
  }

  // The browser keeps a previewed photo in memory until told otherwise.
  const preview = attachment?.preview;
  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  /** Nothing prepared for one customer may follow you to another. */
  function switchTo(conversationId) {
    setAttachment(null);
    setThreadLimit(THREAD_STEP);
    setError(null);
    setThreadError(null);
    setSelectedId(conversationId);
  }

  /** Keep the address on the open chat, so an alert for another one always changes it. */
  function choose(conversationId) {
    const address = conversationId ? `/inbox?chat=${conversationId}` : "/inbox";
    // On a phone a chat is a screen of its own, so Back has to find the list.
    if (narrow && conversationId && !selectedId) window.history.pushState({ over: true }, "", address);
    else window.history.replaceState(null, "", address);
    setSelectedId(conversationId);
  }

  /** Close the top screen the way the phone's own Back button does. */
  function goBack(address) {
    if (window.history.state?.over) window.history.back();
    else window.history.replaceState(null, "", address);
  }

  function showInfo(open) {
    const address = `/inbox?chat=${activeId}`;
    if (!open) goBack(address);
    else window.history.pushState({ over: true }, "", `${address}&info=1`);
  }

  const needle = useDebounced(search.trim());
  const list = useResource(
    `/api/conversations?limit=${listLimit}${needle ? `&search=${encodeURIComponent(needle)}` : ""}`,
    { refreshMs: 15000, keepPrevious: true },
  );
  const channels = useResource("/api/channels", { refreshMs: 60000 });
  const conversations = useMemo(() => list.data?.conversations ?? [], [list.data]);
  const ranked = useMemo(
    () => (narrow ? newestFirst(conversations) : rankConversations(conversations)),
    [conversations, narrow],
  );
  const counts = useMemo(() => countByAcuity(conversations), [conversations]);

  const filtered = useMemo(() => {
    return ranked.filter((conversation) => {
      if (level && acuityOf(conversation).level !== level) return false;
      return !mine || conversation.assignedUserId === user?.id;
    });
  }, [ranked, level, mine, user?.id]);

  const activeId = selectedId ?? (narrow ? null : filtered[0]?.id ?? null);
  const draft = drafts[activeId] ?? "";

  useEffect(() => {
    openChat.current = activeId;
  }, [activeId]);

  /** Starting a reply settles which chat is open, so a re-ranked list cannot swap it. */
  function holdChat() {
    if (activeId && !selectedId) choose(activeId);
  }

  function setDraft(text) {
    holdChat();
    setDrafts((current) => ({ ...current, [activeId]: text }));
  }

  function openConversation(conversationId) {
    switchTo(conversationId);
    choose(conversationId);
  }

  const loadThread = useCallback((conversationId) => {
    if (!conversationId) return undefined;
    return Promise.all([
      api.get(`/api/conversations/${conversationId}`),
      api.get(`/api/conversations/${conversationId}/messages?limit=${threadLimit}`),
    ])
      .then(([detailResult, messagesResult]) => {
        // A slow answer for the chat you just left must not replace this one.
        if (openChat.current !== conversationId) return;
        setDetail(detailResult.conversation);
        setMessages(messagesResult.messages ?? []);
        setMessagesFor(conversationId);
        setThreadError(null);
      })
      .catch((caught) => {
        if (openChat.current === conversationId) setThreadError(caught?.message ?? "Could not open that conversation");
      });
  }, [threadLimit]);

  useEffect(() => {
    if (!activeId) return undefined;
    loadThread(activeId);
    return undefined;
  }, [activeId, loadThread]);

  // Keep the open thread live while an operator is looking at it. The list
  // already refreshes; without this the thread would only update on reply.
  useEffect(() => {
    if (!activeId) return undefined;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") loadThread(activeId);
    }, 10000);
    return () => clearInterval(timer);
  }, [activeId, loadThread]);

  // A chat should open at the newest message, and stay pinned there unless the
  // operator has scrolled up to read history.
  useEffect(() => {
    stickToBottom.current = true;
  }, [activeId]);

  useEffect(() => {
    const element = threadRef.current;
    if (element && stickToBottom.current) element.scrollTop = element.scrollHeight;
  }, [activeId, messages.length, messagesFor]);

  const chatOnPhone = narrow && Boolean(activeId);
  useFitAboveKeyboard(chatRef, chatOnPhone);

  // The keyboard makes the thread shorter; keep the newest message above it.
  useEffect(() => {
    const element = threadRef.current;
    if (!element || !chatOnPhone) return undefined;
    const watch = new ResizeObserver(() => {
      if (stickToBottom.current) element.scrollTop = element.scrollHeight;
    });
    watch.observe(element);
    return () => watch.disconnect();
  }, [chatOnPhone, messagesFor]);

  function trackScroll(event) {
    const element = event.currentTarget;
    stickToBottom.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < 64;
  }

  /** A photo grows as it loads and would push the newest message out of sight. */
  function photoLoaded(event) {
    const element = event.currentTarget;
    if (stickToBottom.current) element.scrollTop = element.scrollHeight;
  }

  const act = useCallback(
    async (path, body) => {
      setBusy(true);
      setError(null);
      try {
        await api.post(path, body);
        list.reload();
        if (activeId) await loadThread(activeId);
      } catch (caught) {
        setError(caught?.message ?? "That action failed");
      } finally {
        setBusy(false);
      }
    },
    [list, loadThread, activeId],
  );

  async function loadTemplatesFor(phoneNumberId) {
    if (!phoneNumberId) return;
    setTemplatesLoading(true);
    setTemplatesError(null);
    setTemplates([]);
    try {
      const result = await api.get(
        `/api/whatsapp/templates?phoneNumberId=${encodeURIComponent(phoneNumberId)}`,
      );
      setTemplates(result.templates ?? []);
      if ((result.templates ?? []).length === 0) {
        setTemplatesError("This number has no templates yet. Create one on the Templates page.");
      }
    } catch (caught) {
      setTemplates([]);
      setTemplatesError(caught?.message ?? "Could not load templates");
    } finally {
      setTemplatesLoading(false);
    }
  }

  function pickFile() {
    holdChat();
    filePicker.current?.click();
  }

  async function filePicked(event) {
    const file = event.target.files?.[0];
    event.target.value = ""; // so the same file can be picked again
    if (!file) return;
    const chatId = activeId;
    setError(null);
    try {
      const ready = await prepareAttachment(file);
      if (openChat.current !== chatId) return;
      setAttachment({ ...ready, preview: ready.type === "image" ? URL.createObjectURL(ready.file) : null });
    } catch (caught) {
      if (openChat.current === chatId) setError(caught.message);
    }
  }

  function openTemplates() {
    holdChat();
    setAttachment({
      type: "template",
      name: "",
      language: "en_US",
      components: "",
    });
    if (selected?.phoneNumberId) loadTemplatesFor(selected.phoneNumberId);
  }

  async function sendReply(event) {
    event.preventDefault();
    if (!activeId || busy) return;

    const text = draft.trim();
    const isTemplate = attachment?.type === "template";
    const hasFile = Boolean(attachment?.file);
    const hasTemplate = Boolean(isTemplate && attachment.name?.trim());

    if (!hasFile && !hasTemplate && !text) return;
    if (attachment && !hasFile && !hasTemplate) return;

    let components;
    if (isTemplate && attachment.components?.trim()) {
      try {
        components = JSON.parse(attachment.components);
      } catch {
        setError("Template components must be valid JSON");
        return;
      }
    }

    // Checked before a large file is uploaded for nothing.
    if (hasFile && text.length > CAPTION_MAX) {
      setError(`A caption must be at most ${CAPTION_MAX} characters`);
      return;
    }

    setBusy(true);
    setError(null);
    let handedOver = false; // from here on the customer may have it
    try {
      let upload = attachment?.upload;
      if (hasFile && !upload) {
        ({ upload } = await api.post(`/api/conversations/${activeId}/attachments`, attachment.file));
        // Kept, so trying again sends this same upload and cannot send it twice.
        setAttachment((current) => (current === attachment ? { ...current, upload } : current));
      }
      const payload = isTemplate
        ? {
            type: "template",
            template: {
              name: attachment.name.trim(),
              language: attachment.language?.trim() || "en_US",
              ...(components ? { components } : {}),
            },
          }
        : hasFile
          ? {
              type: attachment.type,
              media: {
                upload,
                caption: text || undefined,
                filename: attachment.filename,
              },
            }
          : { type: "text", text };

      const signature = `${activeId}:${JSON.stringify(payload)}`;
      if (pendingSend.current?.signature !== signature) {
        pendingSend.current = { signature, id: crypto.randomUUID() };
      }
      handedOver = true;
      const result = await api.post(`/api/conversations/${activeId}/messages`, {
        ...payload,
        clientMessageId: pendingSend.current.id,
      });
      pendingSend.current = null;
      // A file takes a while, and the next message may already be half written.
      setDrafts((current) => (current[activeId]?.trim() === text ? { ...current, [activeId]: "" } : current));
      if (openChat.current === activeId) {
        stickToBottom.current = true;
        setAttachment(null);
        setMessages((current) =>
          current.some((message) => message.id === result.message.id) ? current : [...current, result.message],
        );
        setDetail((current) => (current ? { ...current, mode: "human", status: "pending" } : current));
      }
      list.reload();
    } catch (caught) {
      // Our server's answer settles the attempt. A lost connection, a gateway's
      // error page or "already being sent" does not: trying again must be the same send.
      if (caught?.code && caught.status && !caught.details?.sending) pendingSend.current = null;
      // The upload itself may be what was refused, so the next try starts afresh.
      if (caught?.status === 400) setAttachment((current) => (current?.upload ? { ...current, upload: null } : current));
      const reason = caught?.message ?? "The message did not send";
      if (openChat.current === activeId) setError(reason);
      else {
        // They have moved on, and the file with them: say it where they are, until they close it.
        const who = personName(selectedContact);
        const refused = !handedOver || (caught?.code && caught.status >= 400 && caught.status < 500 && caught.status !== 409);
        toast.error(
          refused ? `Not sent to ${who}. ${reason}` : `We could not confirm your message to ${who}. Check that chat before sending it again.`,
          { duration: Infinity, closeButton: true },
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const selected =
    (detail && detail.id === activeId ? detail : null) ??
    conversations.find((row) => row.id === activeId) ??
    null;
  const selectedContact = selected?.contact ?? null;
  const selectedAcuity = selected ? acuityOf(selected) : ACUITY[4];
  const thread = messagesFor === activeId ? messages : NO_MESSAGES;
  const threadLoading = Boolean(activeId) && messagesFor !== activeId;
  const openCount = counts[1] + counts[2] + counts[3];

  const history = selected
    ? conversations.filter(
        (row) => row.contactId === selected.contactId && row.id !== selected.id,
      )
    : [];

  const grouped = useMemo(() => {
    const byDay = [];
    for (const message of thread) {
      const day = formatDay(message.timestamp ?? message.createdAt);
      const last = byDay[byDay.length - 1];
      if (!last || last.day !== day) byDay.push({ day, messages: [message] });
      else last.messages.push(message);
    }
    return byDay;
  }, [thread]);

  const canSend = attachment
    ? attachment.type === "template"
      ? Boolean(attachment.name?.trim())
      : Boolean(attachment.file)
    : Boolean(draft.trim());

  const customer = selected ? (
    <>
      <div className="flex flex-col items-center gap-2 border-b px-4 py-5 text-center">
        <PersonAvatar name={personName(selectedContact)} className="size-14 text-base" />
        <div>
          <p className="text-base font-semibold">{personName(selectedContact)}</p>
          <p className="text-xs text-muted-foreground">{phoneOf(selectedContact)}</p>
        </div>
        <div className="flex gap-2">
          <PriorityBadge level={selectedAcuity.level} />
          <ModePill mode={selected.mode} />
        </div>
      </div>

      <div className="space-y-3 border-b px-4 py-4 text-sm">
        {selected.channel === "instagram" ? (
          <DetailRow icon={AtSign} label="Instagram" value={`to @${selected.instagramAccount?.username ?? "account"}`} />
        ) : (
          <DetailRow icon={Phone} label="WhatsApp" value={phoneOf(selectedContact)} />
        )}
        {selectedContact?.createdAt ? (
          <DetailRow icon={MapPin} label="Customer since" value={new Date(selectedContact.createdAt).toLocaleDateString([], { month: "short", year: "numeric" })} />
        ) : null}
        <DetailRow icon={MessageCircle} label="Last message" value={formatRelative(selected.lastMessageAt)} />
      </div>

      <div className="space-y-2 border-b px-4 py-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">Assigned agent</p>
          {!selected.assignedUser && user ? (
            <button
              type="button"
              className="text-xs font-medium text-primary hover:underline"
              disabled={busy}
              onClick={() => act(`/api/conversations/${selected.id}/assign`, { userId: user.id })}
            >
              Assign to me
            </button>
          ) : (
            <button
              type="button"
              className="text-xs font-medium text-primary hover:underline"
              disabled={busy}
              onClick={() => act(`/api/conversations/${selected.id}/assign`, { userId: null })}
            >
              {selected.assignedUser ? "Unassign" : "Assign"}
            </button>
          )}
        </div>
        {selected.assignedUser ? (
          <div className="flex items-center gap-2 rounded-lg border p-2">
            <PersonAvatar name={selected.assignedUser.name} className="size-8" />
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{selected.assignedUser.name}</p>
              <p className="truncate text-xs text-muted-foreground">Agent</p>
            </div>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">Nobody owns this thread yet.</p>
        )}
      </div>

      <div className="space-y-2 border-b px-4 py-4">
        <p className="text-sm font-semibold">Status</p>
        <div className="grid gap-1.5">
          {["open", "pending", "closed"].map((status) => (
            <button
              key={status}
              type="button"
              disabled={busy}
              onClick={() => act(`/api/conversations/${selected.id}/status`, { status })}
              className={`flex items-center justify-between rounded-lg border px-3 py-1.5 text-sm transition-colors ${
                selected.status === status
                  ? "border-primary/40 bg-primary/5 font-medium text-primary"
                  : "hover:bg-muted"
              }`}
            >
              {titleCase(status)}
              {selected.status === status ? <Check className="size-4" /> : null}
            </button>
          ))}
        </div>
      </div>

      <div className="space-y-2 border-b px-4 py-4">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">Tags</p>
        </div>
        {(selectedContact?.tags ?? []).length === 0 ? (
          <p className="text-xs text-muted-foreground">No tags on this contact.</p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {(selectedContact?.tags ?? []).map((tag) => (
              <StatusBadge key={tag} tone="indigo">
                {tag}
              </StatusBadge>
            ))}
          </div>
        )}
      </div>

      <div className="space-y-2 px-4 py-4">
        <p className="text-sm font-semibold">Previous conversations</p>
        {history.length === 0 ? (
          <p className="text-xs text-muted-foreground">First conversation with this customer.</p>
        ) : (
          <ul className="space-y-1.5">
            {history.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  onClick={() => {
                    setAttachment(null);
                    openConversation(row.id);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg border p-2 text-left transition-colors hover:bg-muted"
                >
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-xs text-muted-foreground">
                      {row.lastMessagePreview || "No preview"}
                    </p>
                    <p className="text-xs text-muted-foreground">{formatRelative(row.lastMessageAt)}</p>
                  </div>
                  <PriorityBadge level={acuityOf(row).level} showDot={false} />
                  <ChevronRight className="size-3.5 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  ) : null;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="max-md:hidden">
          <h1 className="text-2xl font-semibold tracking-tight">Inbox</h1>
          <p className="text-sm text-muted-foreground">
            {openCount} open · {counts[1]} need a person
          </p>
        </div>
        <div className="relative ml-auto min-w-0 flex-1 basis-48 md:max-w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search name, number or message"
            aria-label="Search conversations"
            className="pl-8 max-md:h-10 max-md:rounded-full max-md:border-transparent max-md:bg-muted max-md:pl-9"
          />
        </div>
        <Button variant="outline" className="max-md:hidden" onClick={list.reload} aria-label="Refresh">
          <RefreshCw />
          <span className="hidden sm:inline">Refresh</span>
        </Button>
      </div>

      {list.error ? <ErrorAlert error={list.error} /> : null}

      <div className="flex min-h-0 max-md:-mx-4 md:h-[calc(100dvh-11.5rem)] md:overflow-hidden md:rounded-xl md:border md:bg-card">
        <section
            aria-label="Chats"
            inert={chatOnPhone}
            className="flex w-full min-w-0 flex-col md:max-w-[300px] md:shrink-0 md:border-r"
          >
            <div className="flex items-center gap-1 px-2 py-2 max-md:gap-2 max-md:overflow-x-auto max-md:px-4 max-md:pt-0 max-md:[scrollbar-width:none] md:flex-wrap md:border-b max-md:[&::-webkit-scrollbar]:hidden">
              <FilterChip active={!level} onClick={() => setLevel(null)} count={conversations.length}>
                All
              </FilterChip>
              {LEVELS.map((option) => (
                <FilterChip
                  key={option}
                  active={level === option}
                  tone={option}
                  onClick={() => setLevel(level === option ? null : option)}
                  count={counts[option]}
                >
                  {LEVEL_LABEL[option]}
                </FilterChip>
              ))}
              <button
                type="button"
                aria-pressed={mine}
                onClick={() => setMine((value) => !value)}
                className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors max-md:h-8 max-md:px-3.5 max-md:text-sm md:ml-auto ${
                  mine ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted max-md:bg-muted"
                }`}
              >
                Mine
              </button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              {list.loading && conversations.length === 0 ? (
                <div className="space-y-2 p-3">
                  {Array.from({ length: 7 }).map((_, index) => (
                    <Skeleton key={index} className="h-20 w-full rounded-lg" />
                  ))}
                </div>
              ) : filtered.length === 0 ? (
                <div className="p-4">
                  <EmptyState
                    icon={InboxIcon}
                    title="Nothing here"
                    description={
                      needle
                        ? `No chats match "${needle}".`
                        : level || mine
                        ? "No chats match this filter."
                        : "Chats from WhatsApp and Instagram appear here."
                    }
                  />
                </div>
              ) : (
                <ul>
                  {filtered.map((conversation) => {
                    const acuity = acuityOf(conversation);
                    const isSelected = conversation.id === activeId;
                    if (narrow) {
                      return (
                        <li key={conversation.id}>
                          <PhoneChatRow conversation={conversation} onOpen={openConversation} />
                        </li>
                      );
                    }
                    return (
                      <li key={conversation.id}>
                        <button
                          type="button"
                          aria-current={isSelected ? "true" : undefined}
                          onClick={() => openConversation(conversation.id)}
                          className={`flex w-full items-start gap-3 border-b border-l-2 px-3 py-3 text-left transition-colors ${
                            isSelected
                              ? "border-l-primary bg-indigo-50/60 dark:bg-indigo-500/10"
                              : "border-l-transparent hover:bg-muted/50"
                          }`}
                        >
                          <PersonAvatar name={personName(conversation.contact)} className="size-9" />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-semibold">
                                {personName(conversation.contact)}
                              </span>
                              {conversation.unreadCount > 0 ? (
                                <span className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-[11px] font-semibold text-primary-foreground">
                                  {conversation.unreadCount}
                                </span>
                              ) : null}
                              <span className="ml-auto shrink-0 text-xs text-muted-foreground tabular-nums">
                                {formatShortAge(conversation.lastMessageAt)}
                              </span>
                            </div>
                            <p className="mt-0.5 truncate text-sm text-muted-foreground">
                              {conversation.lastMessagePreview || "No message preview"}
                            </p>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <StatusBadge tone="zinc">
                                <MessageCircle className="size-3" />
                                {conversation.channel === "instagram" ? "Instagram" : "WhatsApp"}
                              </StatusBadge>
                              <PriorityBadge level={acuity.level} />
                              <ModePill mode={conversation.mode} />
                            </div>
                          </div>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {conversations.length >= listLimit && listLimit < MOST ? (
                <div className="p-3">
                  <Button
                    variant="outline"
                    size="sm"
                    className="w-full"
                    disabled={list.loading}
                    onClick={() => setListLimit((value) => Math.min(value + LIST_STEP, MOST))}
                  >
                    {list.loading ? "Loading…" : "Show older chats"}
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="border-t px-3 py-1.5 text-xs text-muted-foreground max-md:hidden">
              {filtered.length} shown · priority first, then longest waiting
            </div>
          </section>

        {!narrow || activeId ? (
          <section
            ref={chatRef}
            aria-label="Conversation"
            className="flex min-w-0 flex-1 flex-col max-md:fixed max-md:inset-x-0 max-md:top-0 max-md:z-40 max-md:h-dvh max-md:bg-background"
          >
            {!selected && narrow ? (
              <>
                <header className="flex items-center gap-3 border-b px-2 pt-[env(safe-area-inset-top)]">
                  <Button variant="ghost" size="icon-lg" onClick={() => goBack("/inbox")} aria-label="Back to chats">
                    <ArrowLeft className="size-5" />
                  </Button>
                  <p className="py-4 text-sm text-muted-foreground" role="status">
                    {error ?? threadError ?? "Opening the chat…"}
                  </p>
                </header>
              </>
            ) : !selected ? (
              <div className="grid flex-1 place-items-center p-6">
                <EmptyState
                  icon={MessageCircle}
                  title="Choose a conversation"
                  description="Pick a thread to read the customer's messages and reply."
                />
              </div>
            ) : (
              <>
                <header className="flex items-center gap-3 border-b px-4 py-3 max-md:gap-1 max-md:bg-background max-md:px-2 max-md:py-1.5 max-md:pt-[calc(env(safe-area-inset-top)+0.375rem)]">
                  {narrow ? (
                    <Button variant="ghost" size="icon-lg" onClick={() => goBack("/inbox")} aria-label="Back to chats">
                      <ArrowLeft className="size-5" />
                    </Button>
                  ) : null}
                  {/* From xl up the customer is already on screen. */}
                  <button
                    type="button"
                    aria-label={`About ${personName(selectedContact)}`}
                    onClick={() => showInfo(true)}
                    className="flex min-w-0 items-center gap-3 rounded-lg text-left max-md:min-h-11 max-md:flex-1 xl:pointer-events-none"
                  >
                    <PersonAvatar name={personName(selectedContact)} className="size-9" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-semibold max-md:text-base max-md:leading-5">
                        {personName(selectedContact)}
                      </span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {narrow ? whoHasIt(selected, channels.data) : phoneOf(selectedContact)}
                      </span>
                    </span>
                  </button>
                  <div className="ml-auto flex items-center gap-2 max-md:hidden">
                    <span className="hidden sm:inline-flex">
                      <PriorityBadge level={selectedAcuity.level} />
                    </span>
                    {selected.mode !== "human" ? (
                      <Button size="sm" disabled={busy} onClick={() => act(`/api/conversations/${selected.id}/mode`, { mode: "human" })}>
                        <Headset />
                        Take over
                      </Button>
                    ) : (
                      <Button size="sm" variant="outline" disabled={busy} onClick={() => act(`/api/conversations/${selected.id}/mode`, { mode: "ai" })}>
                        <Bot />
                        Return to AI
                      </Button>
                    )}
                  </div>
                </header>

                {error || threadError ? (
                  <div className="flex items-center gap-2 border-b bg-rose-50 px-4 py-2 text-sm text-rose-700 dark:bg-rose-500/10 dark:text-rose-300">
                    <CircleAlert className="size-4" />
                    {error ?? threadError}
                    <button
                      type="button"
                      className="ml-auto"
                      onClick={() => {
                        setError(null);
                        setThreadError(null);
                      }}
                      aria-label="Dismiss"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                ) : null}

                <div
                  ref={threadRef}
                  onScroll={trackScroll}
                  onLoadCapture={photoLoaded}
                  className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 max-md:overscroll-contain max-md:bg-chat max-md:px-3"
                >
                  {threadLoading ? (
                    <div className="space-y-3">
                      <Skeleton className="h-16 w-2/3 rounded-2xl" />
                      <Skeleton className="ml-auto h-12 w-1/2 rounded-2xl" />
                      <Skeleton className="h-20 w-3/4 rounded-2xl" />
                    </div>
                  ) : thread.length === 0 ? (
                    <p className="py-8 text-center text-sm text-muted-foreground">
                      No messages stored for this conversation.
                    </p>
                  ) : (
                    <>
                    {thread.length >= threadLimit && threadLimit < MOST ? (
                      <div className="text-center">
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => {
                            stickToBottom.current = false;
                            setThreadLimit((value) => Math.min(value + THREAD_STEP, MOST));
                          }}
                        >
                          Show earlier messages
                        </Button>
                      </div>
                    ) : null}
                    {grouped.map((group) => (
                      <div key={group.day} className="space-y-3 max-md:space-y-2">
                        <p className="text-center text-xs font-medium text-muted-foreground max-md:mx-auto max-md:w-fit max-md:rounded-lg max-md:bg-card max-md:px-3 max-md:py-1 max-md:shadow-xs">
                          {group.day}
                        </p>
                        {group.messages.map((message) => (
                          <MessageBubble key={message.id} message={message} />
                        ))}
                      </div>
                    ))}
                    </>
                  )}
                </div>

                <div className="border-t bg-card max-md:pb-[env(safe-area-inset-bottom)]">
                  <WhoAnswers
                    mode={selected.mode}
                    handoff={selected.variables?.handoff}
                    channel={selected.channel}
                    overview={channels.data}
                    busy={busy}
                    onMode={(mode) => act(`/api/conversations/${selected.id}/mode`, { mode })}
                  />

                  <form
                    onSubmit={sendReply}
                    className="p-3 max-md:flex max-md:flex-wrap max-md:items-end max-md:gap-1.5 max-md:p-2 md:space-y-2"
                  >
                    {attachment?.file ? (
                      <FilePreview attachment={attachment} sending={busy} onRemove={() => setAttachment(null)} />
                    ) : null}
                    {attachment?.type === "template" ? (
                      <div className="space-y-2 rounded-lg border bg-muted/30 p-2.5 max-md:w-full">
                        <div className="flex items-center gap-2">
                          <p className="flex-1 text-xs text-muted-foreground">
                            Approved templates can be sent outside the 24-hour service window.
                          </p>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            className="max-md:size-11"
                            aria-label="Close templates"
                            onClick={() => setAttachment(null)}
                          >
                            <X />
                          </Button>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2">
                          <div className="space-y-1">
                            <div className="flex items-center justify-between gap-2">
                              <Label htmlFor="attach-template" className="text-xs">
                                Template
                              </Label>
                              <button
                                type="button"
                                className="inline-flex items-center gap-1 text-xs font-medium text-primary hover:underline"
                                disabled={templatesLoading}
                                onClick={() => loadTemplatesFor(selected.phoneNumberId)}
                              >
                                <RefreshCw
                                  className={`size-3 ${templatesLoading ? "animate-spin" : ""}`}
                                />
                                {templatesLoading ? "Loading" : "Reload"}
                              </button>
                            </div>
                            {templates.length > 0 ? (
                              <Select
                                value={`${attachment.name}:${attachment.language}`}
                                onValueChange={(value) => {
                                  const picked = templates.find(
                                    (template) =>
                                      `${template.name}:${template.language}` === value,
                                  );
                                  if (picked) {
                                    setAttachment({
                                      ...attachment,
                                      name: picked.name,
                                      language: picked.language,
                                    });
                                  }
                                }}
                              >
                                <SelectTrigger id="attach-template" size="sm" className="w-full">
                                  <SelectValue placeholder="Choose a template" />
                                </SelectTrigger>
                                <SelectContent>
                                  {templates.map((template) => (
                                    <SelectItem
                                      key={`${template.name}:${template.language}`}
                                      value={`${template.name}:${template.language}`}
                                    >
                                      {template.name} · {template.language} ·{" "}
                                      {template.status ?? "unknown"}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            ) : (
                              <Input
                                id="attach-template"
                                value={attachment.name}
                                onChange={(event) =>
                                  setAttachment({ ...attachment, name: event.target.value })
                                }
                                placeholder="order_update"
                              />
                            )}
                            {templatesError ? (
                              <p className="text-xs text-rose-700 dark:text-rose-300">
                                {templatesError}
                              </p>
                            ) : null}
                          </div>
                          <div className="space-y-1">
                            <Label htmlFor="attach-template-language" className="text-xs">
                              Language
                            </Label>
                            <Input
                              id="attach-template-language"
                              value={attachment.language}
                              onChange={(event) =>
                                setAttachment({ ...attachment, language: event.target.value })
                              }
                              placeholder="en_US"
                            />
                          </div>
                          <div className="space-y-1 sm:col-span-2">
                            <Label htmlFor="attach-components" className="text-xs">
                              Components JSON (optional)
                            </Label>
                            <Textarea
                              id="attach-components"
                              value={attachment.components}
                              onChange={(event) =>
                                setAttachment({ ...attachment, components: event.target.value })
                              }
                              placeholder='[{"type":"body","parameters":[{"type":"text","text":"Ada"}]}]'
                              className="min-h-16 font-mono text-xs"
                            />
                          </div>
                        </div>
                      </div>
                    ) : null}

                    {attachment?.type !== "template" ? (
                      <Textarea
                        aria-label={attachment ? "Caption" : `Reply to ${personName(selectedContact)}`}
                        value={draft}
                        maxLength={attachment ? CAPTION_MAX : undefined}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                            sendReply(event);
                          }
                        }}
                        placeholder={
                          attachment
                            ? narrow
                              ? "Add a caption"
                              : "Add a caption (optional)…"
                            : narrow
                              ? "Message"
                              : `Reply as ${user?.name ?? "operator"}…`
                        }
                        className="resize-none max-md:order-2 max-md:max-h-32 max-md:min-h-11 max-md:w-0 max-md:flex-1 max-md:rounded-3xl max-md:bg-background max-md:px-4 max-md:py-2.5 md:min-h-20"
                      />
                    ) : null}
                    <div className="flex items-center gap-1 max-md:contents">
                      {selected.channel === "instagram" ? null : (
                        <>
                          <input
                            ref={filePicker}
                            type="file"
                            hidden
                            accept={ACCEPTED_FILES}
                            aria-label="Photo or document to send"
                            onChange={filePicked}
                          />
                          <Button
                            type="button"
                            variant={attachment?.file ? "secondary" : "ghost"}
                            size={narrow ? "icon-lg" : "icon-sm"}
                            className="max-md:order-1 max-md:size-11 max-md:rounded-full"
                            aria-label="Attach a photo or document"
                            title="Attach a photo or document"
                            disabled={busy}
                            onClick={pickFile}
                          >
                            <Paperclip />
                          </Button>
                          {attachment?.file ? null : (
                            <Button
                              type="button"
                              variant={attachment ? "secondary" : "ghost"}
                              size={narrow ? "icon-lg" : "icon-sm"}
                              className="max-md:order-1 max-md:size-11 max-md:rounded-full"
                              aria-label="Send a template"
                              title="Send a template"
                              aria-pressed={Boolean(attachment)}
                              disabled={busy}
                              onClick={() => (attachment ? setAttachment(null) : openTemplates())}
                            >
                              <LayoutTemplate />
                            </Button>
                          )}
                        </>
                      )}
                      <span className="ml-1 hidden text-xs text-muted-foreground md:inline">
                        {selected.mode === "human" ? "Replying as you" : "Sending switches to human mode"}
                      </span>
                      <Button
                        type="submit"
                        size="sm"
                        className="ml-auto max-md:order-3 max-md:size-11 max-md:rounded-full max-md:p-0"
                        disabled={busy || !canSend}
                        // Keep the keyboard up, to go on typing.
                        onMouseDown={(event) => event.preventDefault()}
                      >
                        <Send className="size-3.5 max-md:size-5" />
                        <span className="max-md:sr-only">{busy ? "Sending…" : "Send"}</span>
                      </Button>
                    </div>
                  </form>
                </div>
              </>
            )}
          </section>
        ) : null}

        {selected ? (
          <aside className="hidden w-[260px] shrink-0 flex-col overflow-y-auto border-l xl:flex" aria-label="Customer">
            {customer}
          </aside>
        ) : null}
        {selected ? (
          <Sheet open={infoOpen} onOpenChange={showInfo}>
            <SheetContent
              aria-describedby={undefined}
              className="gap-0 overflow-y-auto pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] max-md:data-[side=right]:w-full"
            >
              <SheetHeader className="border-b">
                <SheetTitle>Customer</SheetTitle>
              </SheetHeader>
              {customer}
            </SheetContent>
          </Sheet>
        ) : null}
      </div>
    </div>
  );
}

function FilterChip({ active, tone, count, onClick, children }) {
  const toneRing =
    tone === 1
      ? "data-[active=true]:bg-rose-50 data-[active=true]:text-rose-700"
      : tone === 2
        ? "data-[active=true]:bg-amber-50 data-[active=true]:text-amber-800"
        : tone === 3
          ? "data-[active=true]:bg-indigo-50 data-[active=true]:text-indigo-700"
          : "data-[active=true]:bg-primary data-[active=true]:text-primary-foreground";
  return (
    <button
      type="button"
      data-active={active}
      onClick={onClick}
      aria-pressed={Boolean(active)}
      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted max-md:h-8 max-md:px-3.5 max-md:text-sm max-md:data-[active=false]:bg-muted ${toneRing}`}
    >
      {children}
      <span className="rounded-full bg-black/5 px-1.5 tabular-nums dark:bg-white/10">{count}</span>
    </button>
  );
}

function DetailRow({ icon: Icon, label, value }) {
  return (
    <div className="flex items-center gap-2.5">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="truncate text-sm">{value}</p>
      </div>
    </div>
  );
}

function hasMedia(message) {
  const media = message.media;
  return Boolean(
    media &&
      typeof media === "object" &&
      (typeof media.id === "string" || typeof media.link === "string"),
  );
}

function flowResponseEntries(message) {
  const raw = message?.interactive?.nfm_reply?.response_json;
  if (raw === undefined || raw === null || raw === "") return [];

  let data = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return [{ key: "response", value: raw }];
    }
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    return [{ key: "response", value: String(data) }];
  }
  return Object.entries(data).map(([key, value]) => ({
    key,
    value:
      value && typeof value === "object" ? JSON.stringify(value) : String(value ?? ""),
  }));
}

/**
 * Renders stored media through the authenticated proxy (Meta media ids expire
 * and the bytes require the tenant's token). Some media is a public link instead.
 */
function MessageMedia({ message, mediaLink }) {
  // Customers' files, the team's and the AI's voice replies are all stored with Meta.
  const storedId = typeof message.media?.id === "string" ? message.media.id : null;
  const [url, setUrl] = useState(mediaLink || null);
  const [failed, setFailed] = useState(null);

  useEffect(() => {
    if (mediaLink || !storedId) return undefined;

    let cancelled = false;
    let objectUrl = null;

    api
      .blob(`/api/whatsapp/media/${message.id}`)
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((caught) => {
        if (!cancelled) setFailed(caught?.message || "Try again later.");
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [storedId, mediaLink, message.id]);

  if (failed) {
    return (
      <p className="text-xs opacity-80">
        {message.media?.filename || titleCase(message.type)} cannot be shown. {failed}
      </p>
    );
  }

  if (!url) return <Skeleton className="h-32 w-48 rounded-lg" />;

  const filename = message.media?.filename || "Document";
  const caption = message.media?.caption || message.text || "";

  if (message.type === "image" || message.type === "sticker") {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={url}
        alt={caption || "Image attachment"}
        loading="lazy"
        className="max-h-64 rounded-lg object-contain"
      />
    );
  }

  if (message.type === "video") {
    return <video src={url} controls className="max-h-64 rounded-lg" />;
  }

  if (message.type === "audio") {
    return <audio src={url} controls className="w-full min-w-52" />;
  }

  if (message.type === "document") {
    return (
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        download={filename}
        className="flex items-center gap-2 underline underline-offset-2"
      >
        <FileText className="size-4 shrink-0" />
        {filename}
      </a>
    );
  }

  return null;
}

/** The buttons or list rows we sent under a message. */
function offeredOptions(message) {
  const action = message.direction === "outbound" ? message.interactive?.action : null;
  const buttons = (action?.buttons ?? []).map((button) => button.reply?.title);
  const rows = (action?.sections ?? []).flatMap((section) => (section.rows ?? []).map((row) => row.title));
  const form = message.interactive?.type === "flow" ? action?.parameters?.flow_cta : null;
  return [...buttons, ...rows, form].filter(Boolean);
}

/** The same signs as WhatsApp: a clock, one tick sent, two delivered, blue once read. */
const TICKS = {
  queued: { icon: Clock, label: "Sending" },
  sent: { icon: Check, label: "Sent" },
  delivered: { icon: CheckCheck, label: "Delivered" },
  read: { icon: CheckCheck, label: "Read", tone: "text-sky-600 md:text-sky-500" },
  failed: { icon: CircleAlert, label: "Not sent", tone: "text-rose-600 md:text-rose-500" },
};

function Ticks({ status }) {
  const { icon: Icon, label, tone } = TICKS[status] ?? TICKS.sent;
  return <Icon role="img" aria-label={label} className={cn("size-3 shrink-0 max-md:size-3.5", tone)} />;
}

function MessageBubble({ message }) {
  const outbound = message.direction === "outbound";
  const media = message.media ?? null;
  const mediaLink = typeof media?.link === "string" ? media.link : null;
  const caption = message.text ?? media?.caption ?? null;
  const flowEntries = flowResponseEntries(message);
  const templateName = message.template?.name ?? null;
  const place = message.location?.latitude != null ? message.location : null;
  const options = offeredOptions(message);
  const callLines = message.context?.call?.lines ?? [];
  const time = new Date(message.timestamp ?? message.createdAt).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  // On a phone the time sits in the bubble, beside the last words when nothing follows them.
  const besideText =
    caption && !options.length && !callLines.length && !media?.transcribed && !media?.description && !templateName && !message.error;
  const stamp = (
    <span className="float-right mt-1.5 -mb-0.5 ml-3 flex items-center gap-1 text-[11px] leading-4 text-muted-foreground md:hidden">
      {time}
      {outbound ? <Ticks status={message.status} /> : null}
    </span>
  );

  return (
    <div className={`flex items-end gap-2 ${outbound ? "justify-end" : "justify-start"}`}>
      {!outbound ? (
        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-muted text-muted-foreground max-md:hidden">
          <MessageCircle className="size-3.5" />
        </span>
      ) : null}
      <div className="max-w-[75%] max-md:max-w-[84%]">
        <div
          className={cn(
            "space-y-2 rounded-2xl px-3.5 py-2 text-sm max-md:flow-root max-md:rounded-xl max-md:px-2.5 max-md:py-1.5 max-md:text-[15px] max-md:shadow-xs",
            outbound
              ? "rounded-br-md bg-primary text-primary-foreground max-md:rounded-tr-sm max-md:bg-indigo-100 max-md:text-foreground max-md:dark:bg-indigo-500/25"
              : "rounded-bl-md border bg-card max-md:rounded-tl-sm max-md:border-0",
          )}
        >
          {["image", "sticker", "video", "audio", "document"].includes(message.type) ? (
            <MessageMedia message={message} mediaLink={mediaLink} />
          ) : null}

          {flowEntries.length > 0 ? (
            <div className="space-y-1">
              <p className="text-[11px] font-semibold uppercase tracking-wide opacity-70">
                Flow response
              </p>
              <dl className="space-y-0.5">
                {flowEntries.map((entry) => (
                  <div key={entry.key} className="flex gap-2 text-xs">
                    <dt className="min-w-20 shrink-0 opacity-70">{titleCase(entry.key)}</dt>
                    <dd className="break-words font-medium">{entry.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ) : null}

          {place ? (
            <a
              href={`https://www.google.com/maps?q=${place.latitude},${place.longitude}`}
              target="_blank"
              rel="noreferrer"
              className="flex items-start gap-2 underline-offset-2 hover:underline"
            >
              <MapPin className="mt-0.5 size-4 shrink-0" />
              <span>
                <span className="block font-medium">{place.name || "Location"}</span>
                <span className="block text-xs opacity-80">{place.address || "Open in Google Maps"}</span>
              </span>
            </a>
          ) : null}

          {caption ? (
            <p className="break-words whitespace-pre-wrap">
              {caption}
              {besideText ? stamp : null}
            </p>
          ) : null}
          {callLines.length > 0 ? (
            <ol aria-label="What was said on the call" className="space-y-1 border-t pt-2 text-xs">
              {callLines.map((line, index) => (
                <li key={index}>
                  <span className="font-medium">{line.who === "ai" ? "AI" : "Customer"}:</span> {line.text}
                </li>
              ))}
            </ol>
          ) : null}
          {options.length > 0 ? (
            <ul aria-label="Options shown to the customer" className="flex flex-wrap gap-1.5 pb-1">
              {options.map((title) => (
                <li key={title} className="rounded-full border border-current/30 px-2 py-0.5 text-xs">
                  {title}
                </li>
              ))}
            </ul>
          ) : null}
          {caption && media?.transcribed ? (
            <p className="text-xs opacity-70">Written down by the AI. Play it to check.</p>
          ) : null}

          {media?.description ? (
            <details className="text-xs opacity-80">
              <summary className="cursor-pointer">What the AI saw</summary>
              <p className="mt-1 whitespace-pre-wrap">{media.description}</p>
            </details>
          ) : null}

          {templateName ? (
            <p className="font-mono text-xs opacity-80">Template · {templateName}</p>
          ) : null}

          {!caption && !mediaLink && !hasMedia(message) && flowEntries.length === 0 && !templateName && !place ? (
            <p className="opacity-80">[{message.type} message]</p>
          ) : null}

          {message.error ? (
            <p className={`text-xs ${outbound ? "text-primary-foreground/80 max-md:text-rose-700" : "text-rose-600"}`}>
              {message.error}
            </p>
          ) : null}
          {besideText ? null : stamp}
        </div>
        <div
          className={`mt-1 flex max-md:hidden items-center gap-1 text-[11px] text-muted-foreground ${
            outbound ? "justify-end" : ""
          }`}
        >
          {formatDay(message.timestamp ?? message.createdAt)} ·{" "}
          {time}
          {outbound ? <Ticks status={message.status} /> : null}
        </div>
      </div>
    </div>
  );
}
