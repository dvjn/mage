// The items of a thread's menu, in one order wherever it shows: the sidebar's row and the thread's
// header. Each shows only when its action is given; the delete item is set apart.

import {
  ArchiveRestoreIcon,
  ArrowRightLeftIcon,
  BellIcon,
  BellOffIcon,
  LinkIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";

import { DropdownMenuItem, DropdownMenuSeparator } from "@/web/components/ui/dropdown-menu";

export function ThreadMenuItems({
  onFollow,
  onUnfollow,
  onUnarchive,
  onRename,
  onMove,
  onCopyLink,
  onDelete,
}: {
  onFollow?: () => void;
  onUnfollow?: () => void;
  onUnarchive?: () => void;
  onRename?: () => void;
  onMove?: () => void;
  onCopyLink?: () => void;
  onDelete?: () => void;
}) {
  const others = onFollow || onUnfollow || onUnarchive || onRename || onMove || onCopyLink;
  return (
    <>
      {onFollow && (
        <DropdownMenuItem onClick={onFollow}>
          <BellIcon />
          Follow
        </DropdownMenuItem>
      )}
      {onUnfollow && (
        <DropdownMenuItem onClick={onUnfollow}>
          <BellOffIcon />
          Unfollow
        </DropdownMenuItem>
      )}
      {onUnarchive && (
        <DropdownMenuItem onClick={onUnarchive}>
          <ArchiveRestoreIcon />
          Unarchive
        </DropdownMenuItem>
      )}
      {onRename && (
        <DropdownMenuItem onClick={onRename}>
          <PencilIcon />
          Rename
        </DropdownMenuItem>
      )}
      {onMove && (
        <DropdownMenuItem onClick={onMove}>
          <ArrowRightLeftIcon />
          Move to space
        </DropdownMenuItem>
      )}
      {onCopyLink && (
        <DropdownMenuItem onClick={onCopyLink}>
          <LinkIcon />
          Copy link
        </DropdownMenuItem>
      )}
      {onDelete && (
        <>
          {others && <DropdownMenuSeparator />}
          <DropdownMenuItem variant="destructive" onClick={onDelete}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        </>
      )}
    </>
  );
}
