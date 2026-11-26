// Whether this browser lets the app show pop-ups: not at all, not asked yet, allowed, or blocked;
// and asking for it, which only a person's click may do. Phones and tablets count as not at all:
// their browsers freeze a tab in the background, and some show pop-ups only from a service worker.
// Every place that shows it learns of an answer at once, and reads it again when the window comes
// back to the front, as the browser's settings may have changed it meanwhile.

import { useSyncExternalStore } from "react";

export type PopupPermission = "unsupported" | "default" | "granted" | "denied";

// A touch screen with no hover as the main pointer: a phone or tablet in every browser, where the
// user agent says too little (an iPad's Safari reads as a Mac's).
function touchOnly() {
  return window.matchMedia("(pointer: coarse) and (hover: none)").matches;
}

function supported() {
  return typeof Notification !== "undefined" && !touchOnly();
}

export function popupPermission(): PopupPermission {
  return supported() ? Notification.permission : "unsupported";
}

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("focus", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("focus", listener);
  };
}

async function ask() {
  if (!supported()) return;
  await Notification.requestPermission();
  for (const listener of listeners) listener();
}

export function usePopupPermission() {
  const state = useSyncExternalStore(subscribe, popupPermission, () => "unsupported" as const);
  return { state, ask };
}
