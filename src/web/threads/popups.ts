// Shows a browser pop-up for a thread change the feed marked as newly reaching the person, unless
// the thread is open in a focused tab, this one or another of theirs; clicking it opens the thread.
// Every open tab hears the change and tries, and the shared tag makes their pop-ups one. Whether
// a change deserves a pop-up is the server's to say; this only checks focus and shows it.

import type { Popup } from "@/shared/threads/list-feed.ts";
import { popupPermission } from "@/web/lib/popup-permission";

// How long the other tabs have to say they show the thread.
const ASK_TABS_MS = 150;

const CHANNEL = "thread-popups";

// Whether this tab is in front and shows the thread.
function showsHere(threadId: string) {
  return document.hasFocus() && window.location.pathname === `/t/${threadId}`;
}

type Message = { kind: "shown?"; threadId: string; id: string } | { kind: "shown"; id: string };

let channel: BroadcastChannel | null = null;

// The channel the tabs ask each other over, which answers for this tab while it shows a thread.
function tabs() {
  if (channel || typeof BroadcastChannel === "undefined") return channel;
  channel = new BroadcastChannel(CHANNEL);
  channel.addEventListener("message", (event: MessageEvent<Message>) => {
    const message = event.data;
    if (message.kind === "shown?" && showsHere(message.threadId)) {
      channel?.postMessage({ kind: "shown", id: message.id } satisfies Message);
    }
  });
  return channel;
}

// Whether another tab is in front and shows the thread.
async function shownElsewhere(threadId: string) {
  const asking = tabs();
  if (!asking) return false;
  const id = crypto.randomUUID();
  return new Promise<boolean>((resolve) => {
    const heard = (event: MessageEvent<Message>) => {
      if (event.data.kind !== "shown" || event.data.id !== id) return;
      done(true);
    };
    const timer = setTimeout(() => done(false), ASK_TABS_MS);
    function done(shown: boolean) {
      clearTimeout(timer);
      asking?.removeEventListener("message", heard);
      resolve(shown);
    }
    asking.addEventListener("message", heard);
    asking.postMessage({ kind: "shown?", threadId, id } satisfies Message);
  });
}

// Starts answering the other tabs, so a thread open here keeps their pop-ups away.
export function listenForPopups() {
  tabs();
}

export async function showPopup(
  thread: { id: string; title: string },
  popup: Popup,
  open: (threadId: string) => void,
) {
  if (popupPermission() !== "granted") return;
  if (showsHere(thread.id)) return;
  if (await shownElsewhere(thread.id)) return;
  let shown: Notification;
  try {
    // Named and marked as the app's, since the browser shows it beside every other site's.
    shown = new Notification(`Mage · ${thread.title}`, {
      body: popup.line,
      tag: popup.tag,
      // A raster icon: some systems drop an SVG one.
      icon: "/app-icon.png",
    });
  } catch {
    // Some browsers, as Chrome on Android, show them only from a service worker.
    return;
  }
  shown.addEventListener("click", () => {
    window.focus();
    open(thread.id);
    shown.close();
  });
}
