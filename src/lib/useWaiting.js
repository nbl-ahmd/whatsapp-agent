"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "@/lib/api";
import { pushIsOn } from "@/lib/push";

/**
 * Chats waiting for a person. The AI steps aside without telling the customer,
 * so this is how the team finds out: a sound, a message on screen, the number in
 * the tab's title and, when allowed, an alert from the computer itself.
 */

const CHECK_MS = 10_000;
const NOTHING = { total: 0, chats: [] };

export const canAlert = () => typeof window !== "undefined" && "Notification" in window;

/** Two soft notes. Browsers keep it silent until the person has clicked somewhere. */
function chime() {
  try {
    const audio = new AudioContext();
    [660, 880].forEach((pitch, index) => {
      const note = audio.createOscillator();
      const volume = audio.createGain();
      const at = audio.currentTime + index * 0.16;
      note.frequency.value = pitch;
      volume.gain.setValueAtTime(0.0001, at);
      volume.gain.exponentialRampToValueAtTime(0.15, at + 0.02);
      volume.gain.exponentialRampToValueAtTime(0.0001, at + 0.3);
      note.connect(volume).connect(audio.destination);
      note.start(at);
      note.stop(at + 0.32);
    });
    setTimeout(() => audio.close(), 1000);
  } catch {
    // No sound here. The message on screen still shows.
  }
}

/** Someone looking at the chat already sees the new message arrive. */
const isOpen = (chat) =>
  document.visibilityState === "visible" &&
  window.location.pathname === "/inbox" &&
  new URLSearchParams(window.location.search).get("chat") === chat.id;

export const chatLink = (chat) => `/inbox?chat=${chat.id}`;

export function useWaiting() {
  const router = useRouter();
  const pathname = usePathname();
  const [waiting, setWaiting] = useState(NOTHING);
  const known = useRef(null);

  useEffect(() => {
    let active = true;

    const announce = (chat) => {
      const title = `${chat.name} needs you`;
      const text = chat.reason ?? chat.preview ?? "Open the chat to reply";
      const open = () => router.push(chatLink(chat));
      toast(title, {
        id: `waiting-${chat.id}`,
        description: text,
        duration: 15_000,
        // Clear of the bell, which lists the same chats.
        position: "top-center",
        classNames: { description: "!text-muted-foreground" },
        action: { label: "Open chat", onClick: open },
      });
      if (!pushIsOn() && canAlert() && Notification.permission === "granted" && document.visibilityState !== "visible") {
        try {
          const alert = new Notification(title, { body: text, tag: chat.id });
          alert.onclick = () => {
            window.focus();
            open();
            alert.close();
          };
        } catch {
          // Phones allow these only from a service worker.
        }
      }
    };

    // Also while the tab is in the background: that is when an alert matters.
    const check = async () => {
      try {
        const next = await api.get("/api/conversations/waiting");
        if (!active) return;
        const fresh = known.current ? next.chats.filter((chat) => !known.current.has(chat.id) && !isOpen(chat)) : [];
        known.current = new Set(next.chats.map((chat) => chat.id));
        setWaiting(next);
        fresh.slice(0, 3).forEach(announce);
        if (fresh.length) chime();
      } catch {
        // Try again at the next check.
      }
    };
    check();
    const timer = setInterval(check, CHECK_MS);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [router]);

  // Each page sets its own title, so put the number back after every move.
  useEffect(() => {
    const plain = () => document.title.replace(/^\(\d+\) /, "");
    const show = () => {
      const title = waiting.total ? `(${waiting.total}) ${plain()}` : plain();
      if (document.title !== title) document.title = title;
    };
    show();
    const later = setTimeout(show, 500);
    return () => clearTimeout(later);
  }, [waiting.total, pathname]);

  return waiting;
}
