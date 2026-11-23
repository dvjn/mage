// Offers browser pop-ups in a slim row at the top of the page, while this browser has not been
// asked yet: never once they are allowed or blocked, or after the person closed it here.

import { XIcon } from "lucide-react";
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

export function PopupBanner() {
  const { state, ask } = usePopupPermission();
  const [closed, setClosed] = useState(wasClosed);
  if (state !== "default" || closed) return null;
  const close = () => {
    setClosed(true);
    try {
      localStorage.setItem(CLOSED, "1");
    } catch {
      // Closed for this visit only.
    }
  };
  return (
    <div
      role="region"
      aria-label="Notifications"
      className="flex shrink-0 items-center gap-2 border-b px-4 py-1 text-sm"
    >
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        Get notified when a thread needs you
      </span>
      <Button size="sm" variant="outline" onClick={() => void ask()}>
        Enable notifications
      </Button>
      <WithTooltip label="Close">
        <Button size="icon-sm" variant="ghost" aria-label="Close" onClick={close}>
          <XIcon />
        </Button>
      </WithTooltip>
    </div>
  );
}
