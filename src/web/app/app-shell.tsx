// The signed-in app: the sidebar beside the current page, open or collapsed as it was last left,
// and the thread search and the keyboard shortcuts dialog over both. It follows the person's feed
// to keep thread lists current, and badges the tab's icon while a thread needs them. Until the
// browser was asked, a bar across the top of the shell offers pop-ups.

import { Outlet } from "@tanstack/react-router";
import { useEffect } from "react";

import { cn } from "cn";

import { AppSidebar } from "@/web/app/app-sidebar";
import { PopupOffer, usePopupOffer } from "@/web/shell/popup-offer";
import { ShortcutsHelpProvider } from "@/web/shell/shortcuts-help";
import { ThreadSearchProvider } from "@/web/threads/thread-search";
import { SidebarInset, SidebarProvider } from "@/web/components/ui/sidebar";
import { useThreadLists } from "@/web/threads/thread-lists";
import { useNeedsYou } from "@/web/threads/needs-you";

// The sidebar records whether it is open in this cookie each time it is toggled.
function sidebarWasOpen() {
  return !document.cookie.split("; ").includes("sidebar_state=false");
}

// The tab's icon, badged while some thread needs the person.
function TabMarker() {
  const marked = useNeedsYou().total > 0;
  useEffect(() => {
    const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    const href = marked ? "/favicon-attention.svg" : "/favicon.svg";
    if (icon && icon.getAttribute("href") !== href) icon.setAttribute("href", href);
  }, [marked]);
  return null;
}

export function AppShell() {
  useThreadLists();
  const offer = usePopupOffer();
  return (
    <ShortcutsHelpProvider>
      <ThreadSearchProvider>
        {/* The shell fills the window; each page scrolls inside the inset rather than the window.
            The offer runs across the shell's top, and the sidebar starts below it. */}
        <div
          className={cn(
            "flex h-svh flex-col bg-sidebar",
            offer.shown ? "[--offer-height:--spacing(10)]" : "[--offer-height:0px]",
          )}
        >
          <PopupOffer offer={offer} />
          <SidebarProvider defaultOpen={sidebarWasOpen()} className="min-h-0 flex-1">
            <AppSidebar className="top-(--offer-height) h-[calc(100svh-var(--offer-height))]!" />
            <SidebarInset className="min-h-0 overflow-y-auto">
              <Outlet />
            </SidebarInset>
            <TabMarker />
          </SidebarProvider>
        </div>
      </ThreadSearchProvider>
    </ShortcutsHelpProvider>
  );
}
