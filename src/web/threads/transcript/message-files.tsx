// The files a message carries, as a wrapping row of fixed-height image tiles cropped to fill, so
// the transcript does not move as they load; one that cannot be read says so in its place.

import { cn } from "cn";
import { useState } from "react";

import type { FilePart } from "@/shared/files.ts";
import { fileUrl } from "@/web/api/api-client";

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
  if (files.length === 0) return null;
  return (
    <ul aria-label="Images" className="flex flex-wrap gap-2">
      {files.map((file) => (
        <li key={file.fileId}>
          <FileTile threadId={threadId} file={file} size={size} />
        </li>
      ))}
    </ul>
  );
}

function FileTile({
  threadId,
  file,
  size,
}: {
  threadId: string;
  file: FilePart;
  size: "sm" | "md";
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
  return (
    <img
      src={fileUrl(threadId, file.fileId)}
      alt={file.name ?? "Image"}
      loading="lazy"
      onError={() => setFailed(true)}
      className={cn("w-auto min-w-16 max-w-64 rounded-md object-cover surface-raised", height)}
    />
  );
}
