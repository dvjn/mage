// Whether this browser lets the app show pop-ups: not at all, not asked yet, allowed, or blocked;
// and asking for it, which only a person's click may do. Every place that shows it learns of an
// answer at once, and reads it again when the window comes back to the front, as the browser's
// settings may have changed it meanwhile.

import { useSyncExternalStore } from "react";

export type PopupPermission = "unsupported" | "default" | "granted" | "denied";

export function popupPermission(): PopupPermission {
  return typeof Notification === "undefined" ? "unsupported" : Notification.permission;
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
  if (typeof Notification === "undefined") return;
  await Notification.requestPermission();
  for (const listener of listeners) listener();
}

export function usePopupPermission() {
  const state = useSyncExternalStore(subscribe, popupPermission, () => "unsupported" as const);
  return { state, ask };
}
