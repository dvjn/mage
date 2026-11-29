// Files people attach, as other subsystems reach them: the service and store, the object storage
// their bytes are kept in, and reading a file's bytes.

export { createFiles, fileBytes } from "./service.ts";
export type { Files } from "./service.ts";
export { createS3Storage } from "./storage.ts";
export type { Bytes, ObjectStorage } from "./storage.ts";
export { createFileStore } from "./store.ts";
