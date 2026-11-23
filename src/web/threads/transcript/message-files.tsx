// The files a message carries, as a wrapping row of fixed-height image tiles cropped to fill, so
// the transcript does not move as they load; one that cannot be read says so in its place. A tile
// in the transcript opens the image full size, to download; small ones in the waiting tray do not.

import { useParams } from "@tanstack/react-router";
import { cn } from "cn";
import { DownloadIcon } from "lucide-react";
import { useState } from "react";

import type { FilePart } from "@/shared/files.ts";
import { fileUrl } from "@/web/api/api-client";
import { ResponsiveDialog, ResponsiveDialogContent } from "@/web/components/responsive-dialog";
import { buttonVariants } from "@/web/components/ui/button";
import { DialogFooter, DialogHeader, DialogTitle } from "@/web/components/ui/dialog";

export function MessageFiles({
  threadId,
  files,
  size = "md",
}: {
  threadId: string;
  files: readonly FilePart[];
  // Small in the tray of waiting messages.
  size?: "sm" | "md";
}) {
  // The file shown full size, by id.
  const [open, setOpen] = useState<string | null>(null);
  if (files.length === 0) return null;
  const shown = files.find((file) => file.fileId === open);
  return (
    <>
      <ul aria-label="Images" className="flex flex-wrap gap-2">
        {files.map((file) => (
          <li key={file.fileId}>
            <FileTile
              threadId={threadId}
              file={file}
              size={size}
              {...(size === "md" && { onOpen: () => setOpen(file.fileId) })}
            />
          </li>
        ))}
      </ul>
      {size === "md" && (
        <ResponsiveDialog open={!!shown} onOpenChange={(next) => !next && setOpen(null)}>
          {shown && (
            <ResponsiveDialogContent className="sm:max-w-4xl">
              <DialogHeader>
                <DialogTitle className={cn(!shown.name && "sr-only")}>
                  {shown.name ?? "Image"}
                </DialogTitle>
              </DialogHeader>
              <img
                src={fileUrl(threadId, shown.fileId)}
                alt={shown.name ?? "Image"}
                className="mx-auto max-h-[70svh] max-w-full object-contain"
              />
              <DialogFooter>
                <a
                  href={fileUrl(threadId, shown.fileId, { download: true })}
                  download={shown.name ?? ""}
                  className={buttonVariants({ variant: "outline" })}
                >
                  <DownloadIcon />
                  Download
                </a>
              </DialogFooter>
            </ResponsiveDialogContent>
          )}
        </ResponsiveDialog>
      )}
    </>
  );
}

// The files in the thread shown, which holds them; nothing outside one.
export function ThreadFiles({ files }: { files: readonly FilePart[] }) {
  const { threadId } = useParams({ strict: false });
  if (!threadId) return null;
  return <MessageFiles threadId={threadId} files={files} />;
}

function FileTile({
  threadId,
  file,
  size,
  onOpen,
}: {
  threadId: string;
  file: FilePart;
  size: "sm" | "md";
  // Shows it full size; a tile without it does nothing when clicked.
  onOpen?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  const height = size === "sm" ? "h-12" : "h-32";
  if (failed) {
    return (
      <div
        className={cn(
          "flex items-center rounded-md px-3 text-xs text-muted-foreground surface-raised",
          height,
        )}
      >
        Image unavailable
      </div>
    );
  }
  const image = (
    <img
      src={fileUrl(threadId, file.fileId)}
      alt={file.name ?? "Image"}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn("w-auto min-w-16 max-w-64 rounded-md object-cover surface-raised", height)}
    />
  );
  if (!onOpen) return image;
  return (
    <button
      type="button"
      aria-label={`View ${file.name ?? "image"}`}
      onClick={onOpen}
      className="block cursor-zoom-in rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      {image}
    </button>
  );
}
