// What every subsystem stands on, as they reach it: async helpers, the cipher for credentials, the
// config, the refusals services raise, hooks, the logger, and tracing with its relay. The tracing
// SDK is loaded only when tracing is on, before the database driver it traces.

export { everyAsync, filterAsync, findAsync, mapAsync, serialByKey, someAsync } from "./async.ts";
export type { Serial } from "./async.ts";
export { createCipher } from "./cipher.ts";
export type { Cipher } from "./cipher.ts";
export { loadConfig } from "./config.ts";
export type { Config, StorageConfig } from "./config.ts";
export { ServiceError } from "./errors.ts";
export { createHooks } from "./hooks.ts";
export type { Hooks } from "./hooks.ts";
export { createLogger, createPrettyDestination } from "./logger.ts";
export type { Logger } from "./logger.ts";
export { createTraceRelay } from "./trace-relay.ts";
export type { TraceRelay } from "./trace-relay.ts";
export { contentRecorded, createRunTraces, modelTelemetry, tracer } from "./tracing.ts";
export type { RunTraces } from "./tracing.ts";

export const loadTracingSdk = async () => import("./tracing-sdk.ts");
