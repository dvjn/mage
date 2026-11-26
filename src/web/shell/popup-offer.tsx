// Offers browser pop-ups in a bar across the top of the app, above the sidebar and the page, while
// this browser has not been asked yet: never once they are allowed or blocked, or after the person
// closed the offer here.

import { BellIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { WithTooltip } from "@/web/components/with-tooltip";
import { Button } from "@/web/components/ui/button";
import { usePopupPermission } from "@/web/lib/popup-permission";

const CLOSED = "popup-banner-closed";

function wasClosed() {
  try {
    return localStorage.getItem(CLOSED) === "1";
  } catch {
    return false;
  }
}

export interface PopupOfferState {
  shown: boolean;
  ask: () => void;
  close: () => void;
}

// Whether the offer shows; the shell makes room for it above the sidebar and the page.
export function usePopupOffer(): PopupOfferState {
  const { state, ask } = usePopupPermission();
  const [closed, setClosed] = useState(wasClosed);
  return {
    shown: state === "default" && !closed,
    ask: () => void ask(),
    close: () => {
      setClosed(true);
      try {
        localStorage.setItem(CLOSED, "1");
      } catch {
        // Closed for this visit only.
      }
    },
  };
}

export function PopupOffer({ offer }: { offer: PopupOfferState }) {
  if (!offer.shown) return null;
  return (
    <div
      role="region"
      aria-label="Notifications"
      className="flex min-h-10 shrink-0 items-center gap-2 border-b border-border px-4 py-2 text-sm text-sidebar-foreground md:h-10 md:py-0"
    >
      <BellIcon className="size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 leading-snug md:truncate">
        Get notified when a thread needs you
      </span>
      <Button size="sm" variant="outline" onClick={offer.ask}>
        Enable notifications
      </Button>
      <WithTooltip label="Close">
        <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={offer.close}>
          <XIcon />
        </Button>
      </WithTooltip>
    </div>
  );
}
