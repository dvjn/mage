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

// What a statement was asked with: its values, and where the code that asked for it awaited it.
interface Asked {
  values: readonly unknown[];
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
          requestHook: (span, { query }) =>
            asked.set(span, { values: query.values ?? [], at: awaited() ?? new Error() }),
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
  // Its values, written out, so two statements asked with the same ones compare equal.
  values: string;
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
        values: written(how?.values ?? []),
        frames: () => framesOf(how?.at),
      };
    });
  const texts = statements.map((one) => one.text);
  return { result, count: texts.length, texts, statements };
}

function written(values: readonly unknown[]) {
  try {
    return JSON.stringify(values);
  } catch {
    return values.map(String).join(", ");
  }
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
// Statements that write, which a path runs once for each thing it writes, and which change what
// they write each time even with the same values.
const WRITES = /^\s*(insert|update|delete)\b/i;
// The layers below the features, which ask for statements on a feature's behalf.
const PLATFORM = /\((db|kernel|sync)\//;

// A statement that ran more than once in one piece of work.
export interface Repeat {
  // The feature function that asked for it, as `name (feature/file.ts)`.
  at: string;
  // How often it ran, and with how many different sets of values.
  times: number;
  distinct: number;
  text: string;
  // The paths that asked for it, each with how often.
  callers: string[];
}

// The reads of the work that ran with the same values more than once, which reads again what it
// already read, or with different values more than `loop` times, which reads a list one item at a
// time; one entry for each function that asked for them, most frequent first. Writes,
// transactions and notifications are left out.
export function repeated(statements: readonly Statement[], loop = 3): Repeat[] {
  const byText = new Map<string, Statement[]>();
  for (const one of statements) {
    if (FRAMING.test(one.text) || WRITES.test(one.text)) continue;
    byText.set(one.text, [...(byText.get(one.text) ?? []), one]);
  }
  const byAt = new Map<string, Repeat & { counted: Map<string, number> }>();
  for (const [text, all] of byText) {
    const distinct = new Set(all.map((one) => one.values)).size;
    if (all.length === distinct && all.length <= loop) continue;
    const chains = all.map((one) => {
      const frames = one.frames();
      const from = frames.findIndex((frame) => !PLATFORM.test(frame));
      return from < 0 ? [] : frames.slice(from, from + 4);
    });
    const at = (chains.find((chain) => chain[0])?.[0] ?? "unknown").replace(/:\d+\)$/, ")");
    const repeat = byAt.get(at) ?? {
      at,
      times: 0,
      distinct: 0,
      text: text.replace(/\s+/g, " ").slice(0, 160),
      callers: [],
      counted: new Map<string, number>(),
    };
    repeat.times += all.length;
    repeat.distinct += distinct;
    for (const chain of chains.map((one) => one.join(" < ") || "unknown")) {
      repeat.counted.set(chain, (repeat.counted.get(chain) ?? 0) + 1);
    }
    byAt.set(at, repeat);
  }
  return [...byAt.values()]
    .map(({ counted, ...repeat }) => ({
      ...repeat,
      callers: [...counted]
        .sort((a, b) => b[1] - a[1])
        .map(([chain, count]) => `${count}× ${chain}`),
    }))
    .sort((a, b) => b.times - a.times || a.at.localeCompare(b.at));
}

// A repeat as an allow-list names it: the function that asked, and how often with how many sets
// of values.
export function repeatKey({ at, times, distinct }: Repeat) {
  return `${at} ${times}×${distinct === times ? "" : ` (${distinct} distinct)`}`;
}

// The repeats written out for a failure message: each statement, and who asked for it.
export function describeRepeats(repeats: readonly Repeat[]) {
  return repeats
    .map(
      (one) =>
        `${repeatKey(one)}\n  ${one.text}\n${one.callers.map((caller) => `    ${caller}`).join("\n")}`,
    )
    .join("\n");
}
