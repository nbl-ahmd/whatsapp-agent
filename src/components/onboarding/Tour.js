"use client";

import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";

/**
 * A guided walk through the real app: each step opens the page it talks about
 * and lights up the part to look at. Built in rather than bought: it is one
 * outline and one card. A step whose target is not on screen (the menu on a
 * phone, a channel that is not connected yet) shows its card in the middle.
 */

const STEPS = [
  {
    href: "/dashboard",
    target: null,
    title: "Welcome! Here is the whole app in one minute",
    body: "We will visit the six places that matter. Leave at any time; you can restart the tour from the help menu.",
  },
  {
    href: "/whatsapp",
    target: "whatsapp",
    title: "WhatsApp lives here",
    body: "Connect your number, then choose what is automatic with simple on and off switches. No Meta account yet? Add a practice number.",
  },
  {
    href: "/instagram",
    target: "instagram",
    title: "Instagram works the same way",
    body: "AI answers in DMs, fixed auto-replies, and a private message to people who comment. Each has its own switch.",
  },
  {
    href: "/knowledge",
    target: "knowledge",
    title: "Teach it about your business",
    body: "Write your prices, opening hours and policies here. The AI answers from this, so it does not have to guess.",
  },
  {
    href: "/ai-agents",
    target: "ai-agents",
    title: "Decide how your AI talks",
    body: "Set its tone, what it may do, and when it should pass a chat to a person.",
  },
  {
    href: "/inbox",
    target: "inbox",
    title: "Every chat ends up in the inbox",
    body: "Take over whenever you like. The AI stays quiet in that chat until you hand it back.",
  },
  {
    href: "/dashboard",
    target: "get-started",
    title: "Your next steps are waiting",
    body: "This list ticks itself off as things start working. Begin with the first open one.",
  },
];

const CARD_WIDTH = 340;
const GAP = 14;

function visibleRect(target) {
  if (!target) return null;
  const element = document.querySelector(`[data-tour="${target}"]`);
  const rect = element?.getBoundingClientRect();
  if (!rect || rect.width === 0 || rect.right <= 0 || rect.left >= window.innerWidth) return null;
  return rect;
}

/** Follow the target while the page loads, scrolls or resizes. */
function useTargetRect(target, pathname) {
  const [rect, setRect] = useState(null);
  useEffect(() => {
    let last = "";
    let scrolled = false;
    const measure = () => {
      const next = visibleRect(target);
      if (next && !scrolled) {
        scrolled = true;
        document.querySelector(`[data-tour="${target}"]`).scrollIntoView({ block: "nearest" });
      }
      const key = next ? [next.x, next.y, next.width, next.height].join() : "";
      if (key === last) return;
      last = key;
      setRect(next && { top: next.top, left: next.left, width: next.width, height: next.height });
    };
    const timer = setInterval(measure, 100);
    return () => clearInterval(timer);
  }, [target, pathname]);
  return rect;
}

function cardPosition(rect, height) {
  if (!rect) return { top: "50%", left: "50%", transform: "translate(-50%, -50%)" };
  const { innerWidth, innerHeight } = window;
  const width = Math.min(CARD_WIDTH, innerWidth - 24);
  const beside = rect.left + rect.width + GAP + width < innerWidth;
  const left = beside
    ? rect.left + rect.width + GAP
    : Math.min(Math.max(12, rect.left), innerWidth - width - 12);
  const below = rect.top + rect.height + GAP;
  const top = beside ? rect.top - 8 : below + height < innerHeight ? below : rect.top - height - GAP;
  return { left, top: Math.min(Math.max(12, top), Math.max(12, innerHeight - height - 12)) };
}

export function Tour({ onClose }) {
  const router = useRouter();
  const pathname = usePathname();
  const [index, setIndex] = useState(0);
  const [height, setHeight] = useState(220);
  const card = useRef(null);
  const step = STEPS[index];
  const rect = useTargetRect(step.target, pathname);
  const last = index === STEPS.length - 1;

  const go = useCallback(
    (next) => {
      setIndex(next);
      router.push(STEPS[next].href);
    },
    [router],
  );

  useEffect(() => {
    // Moving focus here makes a screen reader read each step.
    card.current?.focus();
    setHeight(card.current?.offsetHeight ?? 220);
  }, [index]);

  function onKeyDown(event) {
    if (event.key === "Escape") onClose();
    if (event.key === "ArrowRight" && !last) go(index + 1);
    if (event.key === "ArrowLeft" && index > 0) go(index - 1);
    if (event.key !== "Tab") return;
    const buttons = [...card.current.querySelectorAll("button")];
    const edge = event.shiftKey ? buttons[0] : buttons.at(-1);
    if (document.activeElement === edge || document.activeElement === card.current) {
      event.preventDefault();
      (event.shiftKey ? buttons.at(-1) : buttons[0]).focus();
    }
  }

  return (
    <div className="fixed inset-0 z-50">
      {rect ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute rounded-lg ring-2 ring-primary transition-all duration-200 motion-reduce:transition-none"
          style={{
            top: rect.top - 4,
            left: rect.left - 4,
            width: rect.width + 8,
            height: rect.height + 8,
            boxShadow: "0 0 0 9999px rgb(9 9 11 / 0.55)",
          }}
        />
      ) : (
        <div aria-hidden="true" className="absolute inset-0 bg-zinc-950/55" />
      )}

      <div
        ref={card}
        role="dialog"
        aria-modal="true"
        aria-labelledby="tour-title"
        aria-describedby="tour-body"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="absolute max-w-[calc(100vw-24px)] rounded-xl bg-popover p-5 text-popover-foreground shadow-xl outline-none"
        style={{ width: CARD_WIDTH, ...cardPosition(rect, height) }}
      >
        <h2 id="tour-title" className="text-base font-semibold text-balance">
          {step.title}
        </h2>
        <p id="tour-body" className="mt-1.5 text-sm text-muted-foreground">
          {step.body}
        </p>
        <div className="mt-5 flex items-center gap-2">
          <span className="text-xs text-muted-foreground tabular-nums">
            {index + 1} of {STEPS.length}
          </span>
          <span className="ml-auto flex gap-2">
            {last ? null : (
              <Button variant="ghost" size="sm" onClick={onClose}>
                Skip
              </Button>
            )}
            {index > 0 ? (
              <Button variant="outline" size="sm" onClick={() => go(index - 1)}>
                Back
              </Button>
            ) : null}
            <Button size="sm" onClick={() => (last ? onClose() : go(index + 1))}>
              {last ? "Start setting up" : index === 0 ? "Show me around" : "Next"}
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
}
