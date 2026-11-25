// Files people attach to what they post: which kinds are taken, how large and how many, and how a
// message names one. A file's kind is read from its bytes, never from what the browser said.

import * as z from "zod";

// The kinds of file taken; every provider reads these as images.
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;

export type ImageType = (typeof IMAGE_TYPES)[number];

// The most one file may weigh: Bedrock's limit, whose base64 stays under the 5 MB Anthropic's
// models take there.
export const MAX_FILE_BYTES = 3_750_000;

// The most files one message may carry.
export const MAX_FILES_PER_MESSAGE = 10;

// Why images are refused where the model replying takes none.
export const NO_IMAGES = "This model does not take images";

// The most images one request to a model carries, the newest first; older ones are named as text.
// Bedrock takes 20 a message, and Anthropic's models take larger ones only up to 20 a request.
export const MAX_IMAGES_PER_REQUEST = 20;

// The most image bytes one request carries: their base64 stays under the 20 MB Gemini takes for a
// whole request, with room for the conversation.
export const MAX_IMAGE_BYTES_PER_REQUEST = 14_000_000;

// A file as a message names it.
export const filePartSchema = z.object({
  type: z.literal("file"),
  fileId: z.string(),
  mediaType: z.string(),
  name: z.string().optional(),
  size: z.number().int().nonnegative(),
});

export type FilePart = z.infer<typeof filePartSchema>;

// A file just uploaded, to be sent with a message.
export const fileSummarySchema = z.object({
  id: z.string(),
  mediaType: z.string(),
  name: z.string().optional(),
  size: z.number().int().nonnegative(),
});

export type FileSummary = z.infer<typeof fileSummarySchema>;

// The kind of image the bytes are, by their first bytes; null when they are none taken.
export function mediaTypeOf(bytes: Uint8Array): ImageType | null {
  const starts = (offset: number, ...values: number[]) =>
    values.every((value, at) => bytes[offset + at] === value);
  if (starts(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0, 0xff, 0xd8, 0xff)) return "image/jpeg";
  // RIFF....WEBP
  if (starts(0, 0x52, 0x49, 0x46, 0x46) && starts(8, 0x57, 0x45, 0x42, 0x50)) return "image/webp";
  return null;
}
