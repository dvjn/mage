// Spans as an exporter would get them, from one tracer provider for the whole test process, and the
// database queries a piece of work makes among them, from the spans the Postgres driver's
// instrumentation records as tracing does in the server. Loaded before every test file: the
// instrumentation hooks the driver as it loads, once per process, and only when the tests run on a
// real server, since the database in the test's process is not that driver.

import { AsyncLocalStorage } from "node:async_hooks";
import path from "node:path";

import { context, trace } from "@opentelemetry/api";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { node, tracing } from "@opentelemetry/sdk-node";
import { QueryPromise } from "drizzle-orm";
import { PgSelectBase } from "drizzle-orm/pg-core";
import { beforeEach } from "vite-plus/test";

// Where the code that asked for a statement awaited it.
interface Asked {
  at: Error;
}

// Kept across the test files of a process, as the provider registered and the driver hooked are.
const shared = globalThis as {
  testTracing?: {
    exporter: tracing.InMemorySpanExporter;
    provider: node.NodeTracerProvider;
    asked: WeakMap<object, Asked>;
  };
};

function started() {
  const exporter = new tracing.InMemorySpanExporter();
  const provider = new node.NodeTracerProvider({
    spanProcessors: [new tracing.SimpleSpanProcessor(exporter)],
  });
  provider.register();
  const asked = new WeakMap<object, Asked>();
  if (process.env.TEST_DATABASE_URL) {
    const awaited = awaitedFrom();
    registerInstrumentations({
      tracerProvider: provider,
      instrumentations: [
        new PgInstrumentation({
          requireParentSpan: true,
          requestHook: (span) => asked.set(span, { at: awaited() ?? new Error() }),
        }),
      ],
    });
  }
  return { exporter, provider, asked };
}

// Where each query of the ORM was awaited, as the driver hears it from a pool after the code that
// asked for it has moved on. An error keeps its frames and writes them out only when read, so
// statements nobody looks into cost little.
function awaitedFrom() {
  const origin = new AsyncLocalStorage<Error>();
  // A select copies the method from the others when it is defined, so each is wrapped.
  for (const kind of [QueryPromise, PgSelectBase] as unknown as {
    prototype: { then: (...args: unknown[]) => unknown };
  }[]) {
    const then = kind.prototype.then;
    // Wraps the ORM's own, which is what an await of a query calls.
    // oxlint-disable-next-line unicorn/no-thenable
    kind.prototype.then = function (this: unknown, ...args: unknown[]) {
      const limit = Error.stackTraceLimit;
      // Deep enough to pass the ORM and reach the feature that asked.
      Error.stackTraceLimit = 40;
      const at = new Error();
      Error.stackTraceLimit = limit;
      return origin.run(at, () => then.apply(this, args));
    };
  }
  return () => origin.getStore();
}

const { exporter, provider, asked } = (shared.testTracing ??= started());
beforeEach(() => exporter.reset());

// The spans ended so far in the test under way.
export function finishedSpans() {
  return exporter.getFinishedSpans();
}

export const tracer = provider.getTracer("tests");

const PG = "@opentelemetry/instrumentation-pg";

// One statement sent to the database.
export interface Statement {
  text: string;
  // The functions of the server that asked for it, nearest first, as `name (feature/file.ts:line)`.
  frames: () => string[];
}

// Runs the work in a span of its own; answers what it answered, and the queries made under that
// span, begun and ended transactions and notifications among them. With `under`, only those under
// the spans of that name in its trace, as a run's that the work woke.
export async function queries<T>(work: () => Promise<T>, under?: string) {
  const span = tracer.startSpan("work");
  let result: T;
  try {
    result = await context.with(trace.setSpan(context.active(), span), work);
  } finally {
    span.end();
  }
  await provider.forceFlush();
  const { traceId } = span.spanContext();
  const spans = exporter.getFinishedSpans().filter((one) => one.spanContext().traceId === traceId);
  const parents = new Map(spans.map((one) => [one.spanContext().spanId, one]));
  const within = (one: (typeof spans)[number]) => {
    for (let at = one; at; at = parents.get(at.parentSpanContext?.spanId ?? "")!) {
      if (at.name === under) return true;
    }
    return false;
  };
  const statements = spans
    .filter(
      (one) =>
        one.instrumentationScope.name === PG &&
        one.name.startsWith("pg.query") &&
        (!under || within(one)),
    )
    .map((one): Statement => {
      const how = asked.get(one);
      return {
        text: String(one.attributes["db.query.text"] ?? one.attributes["db.statement"] ?? ""),
        frames: () => framesOf(how?.at),
      };
    });
  const texts = statements.map((one) => one.text);
  return { result, count: texts.length, texts, statements };
}

const SERVER = `${path.sep}src${path.sep}server${path.sep}`;

function framesOf(at: Error | undefined) {
  return (at?.stack ?? "")
    .split("\n")
    .filter((line) => line.includes(SERVER) && !line.includes("testing/tracing.ts"))
    .map((line) => {
      const [, name, file] = /^\s*at (?:async )?(?:(.*?) \()?(.*?)(?::\d+)?\)?$/.exec(line) ?? [];
      const where = (file ?? "").slice((file ?? "").lastIndexOf(SERVER) + SERVER.length);
      return `${(name ?? "<anonymous>").replace(/^Object\./, "")} (${where})`;
    });
}

// Statements the platform makes for whoever called it: transactions, locks and notices.
const FRAMING = /^\s*(begin|commit|rollback|savepoint|release)\b|\bpg_notify\(/i;
// The layers below the features, which ask for statements on a feature's behalf.
const PLATFORM = /\(platform\/(db|kernel|sync)\//;

// The statements of the work, one line for each place that asked, as `name (feature/file.ts) <
// caller (feature/file.ts) × n`, sorted. The place is the nearest feature function, mostly a
// store's, and its caller the nearest feature function in another file; framing statements are
// named by their kind and the work they frame. Lines are left out, so an edit elsewhere in a file
// changes none of it.
export function grouped(statements: readonly Statement[]) {
  const counted = new Map<string, number>();
  for (const one of statements) {
    const frames = one.frames().map((frame) => frame.replace(/:\d+\)$/, ")"));
    const from = frames.findIndex((frame) => !PLATFORM.test(frame));
    const at = frames[from];
    const fileOf = (frame: string) => frame.slice(frame.lastIndexOf(" ("));
    const by = at
      ? frames
          .slice(from + 1)
          .find((frame) => !PLATFORM.test(frame) && fileOf(frame) !== fileOf(at))
      : undefined;
    const kind = FRAMING.exec(one.text);
    const named = at
      ? [at, by].filter(Boolean).join(" < ")
      : `unknown: ${one.text.replace(/\s+/g, " ").trim().slice(0, 60)}`;
    const line = kind ? `${(kind[1] ?? "notify").toLowerCase()} ${named}` : named;
    counted.set(line, (counted.get(line) ?? 0) + 1);
  }
  return [...counted]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([line, count]) => `${line} × ${count}`);
}
