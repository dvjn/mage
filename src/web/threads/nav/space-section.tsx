// The sidebar's space section: starts a thread, opens the artifacts gallery, how much of the space
// reaches the person, and the space's settings, as the server lets the person.

import { useMatchRoute } from "@tanstack/react-router";
import { PressLink } from "@/web/components/press-link";
import { BellIcon, ShapesIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";

import type { SpaceSummary } from "@/shared/spaces.ts";
import { ShortcutHint } from "@/web/components/shortcut-keys";
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/web/components/ui/sidebar";
import { LevelDialog } from "@/web/spaces/level-dialog";
import { useNewThread } from "@/web/threads/nav/use-new-thread";

export function SpaceSection({ space }: { space: SpaceSummary }) {
  const matchRoute = useMatchRoute();
  const newThread = useNewThread();
  const [levelOpen, setLevelOpen] = useState(false);
  const hears = space.hear;
  return (
    <SidebarGroup>
      <SidebarGroupLabel>Space</SidebarGroupLabel>
      <SidebarMenu>
        {space.post && (
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={!!matchRoute({ to: "/s/$spaceId/new", params: { spaceId: space.id } })}
              onClick={() => newThread(space.id)}
            >
              <PlusIcon />
              <span>New thread</span>
              <ShortcutHint id="newThread" />
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
        <SidebarMenuItem>
          <SidebarMenuButton
            isActive={!!matchRoute({ to: "/artifacts", fuzzy: true })}
            render={<PressLink to="/artifacts" />}
          >
            <ShapesIcon />
            <span>Artifacts</span>
          </SidebarMenuButton>
        </SidebarMenuItem>
        {hears && (
          <SidebarMenuItem>
            <SidebarMenuButton isActive={levelOpen} onClick={() => setLevelOpen(true)}>
              <BellIcon />
              <span>Notifications</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
        {space.manage && (
          <SidebarMenuItem>
            <SidebarMenuButton
              isActive={
                !!matchRoute({
                  to: "/s/$spaceId/settings",
                  params: { spaceId: space.id },
                  fuzzy: true,
                })
              }
              render={<PressLink to="/s/$spaceId/settings" params={{ spaceId: space.id }} />}
            >
              <Settings2Icon />
              <span>Space settings</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        )}
      </SidebarMenu>
      {hears && <LevelDialog spaceId={space.id} open={levelOpen} onOpenChange={setLevelOpen} />}
    </SidebarGroup>
  );
}
