"use client";

import { useSyncExternalStore } from "react";
import { api } from "@/lib/api";

/**
 * Notifications on this device, also while the app is closed, and installing the
 * app. Both depend on the browser, so everything here first asks what it can do.
 */

const ENDPOINT = "push.endpoint";

export const isInstalled = () =>
  window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;

// An iPad says it is a Mac, but no Mac has a touch screen.
export const isApplePhone = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

let state = { support: "checking", on: false, canInstall: false, installed: false };
let startedFor = null; // the person this device last reported for
let installPrompt = null;
const listeners = new Set();
const SERVER = state;

function set(changes) {
  state = { ...state, ...changes };
  listeners.forEach((listener) => listener());
}

function support() {
  if ("serviceWorker" in navigator && "PushManager" in window && "Notification" in window) {
    return Notification.permission === "denied" ? "blocked" : "ready";
  }
  // iPhones allow notifications only for an app on the home screen.
  return isApplePhone() && !isInstalled() ? "install-first" : "none";
}

function bytes(base64url) {
  const raw = atob(base64url.replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (letter) => letter.charCodeAt(0));
}

async function save(subscription) {
  await api.post("/api/push/devices", subscription.toJSON());
  localStorage.setItem(ENDPOINT, subscription.endpoint);
  set({ on: true, support: "ready" });
}

/**
 * Once per person. When somebody else signs in, without a reload even, the device
 * goes over to them, so it never shows them the previous person's customers.
 */
export async function startPush(userId) {
  if (startedFor === userId) return;
  startedFor = userId;
  set({ support: support(), installed: isInstalled(), canInstall: Boolean(installPrompt) });
  if (!("serviceWorker" in navigator)) return;
  try {
    const registration = await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
    const subscription = await registration.pushManager?.getSubscription();
    if (subscription && localStorage.getItem(ENDPOINT)) await save(subscription);
  } catch (error) {
    console.warn("Notifications could not start", error);
  }
}

/** A new password makes the server forget every device, this one included. */
export function keepPush(userId) {
  startedFor = null;
  return startPush(userId);
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    installPrompt = event;
    set({ canInstall: true });
  });
  window.addEventListener("appinstalled", () => {
    installPrompt = null;
    set({ canInstall: false, installed: true });
  });
}

export async function installApp() {
  const prompt = installPrompt;
  if (!prompt) return;
  // The browser lets one prompt be used once.
  installPrompt = null;
  set({ canInstall: false });
  await prompt.prompt();
}

/** Call from a click: browsers refuse to ask otherwise. */
export async function turnOnPush() {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") {
    set({ support: support() });
    throw new Error("Your browser is not allowing notifications. Allow them for this site in its settings.");
  }
  const { publicKey } = await api.get("/api/push/key");
  const { pushManager } = await navigator.serviceWorker.ready;
  // One made for an older key can no longer be used.
  await (await pushManager.getSubscription())?.unsubscribe();
  await save(await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(publicKey) }));
}

/** Also on sign-out: the next person on this device must not see our customers. */
export async function turnOffPush() {
  const endpoint = localStorage.getItem(ENDPOINT);
  localStorage.removeItem(ENDPOINT);
  startedFor = null;
  set({ on: false });
  // Started before anything waits, while the session is still there to prove who asks.
  const told = endpoint ? api.post("/api/push/devices/remove", { endpoint }).catch(() => {}) : null;
  const registration = await navigator.serviceWorker?.getRegistration();
  await (await registration?.pushManager?.getSubscription())?.unsubscribe();
  await told;
}

export const pushIsOn = () => state.on;

export function usePush() {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => state,
    () => SERVER,
  );
}
