import { describe, expect, it } from "vite-plus/test";

import { threadFixtures } from "@/shared/fixtures/threads.ts";
import type { AnyThreadEvent } from "@/shared/threads/events.ts";
import { createFold, type TranscriptFold } from "@/shared/transcript.ts";

function foldOf(events: readonly AnyThreadEvent[]) {
  const fold = createFold();
  for (const event of events) fold.add(event);
  return fold;
}

// Everything a reader can get from the fold, with the ids of rows any fold of the thread holds.
function read(fold: TranscriptFold, ids: readonly string[]) {
  const transcript = fold.transcript();
  return structuredClone({
    last: fold.last,
    transcript,
    waiting: fold.waiting(),
    rows: transcript.rows.map((_, index) => ({
      turn: fold.turnAt(index),
      changedAt: fold.changedAt(index),
      touchedAt: fold.touchedAt(index),
    })),
    indexOf: ids.map((id) => fold.indexOf(id)),
  });
}

// What a reader holding the fold's transcript holds on to.
function held(fold: TranscriptFold) {
  const { rows, run, usage, context, view } = fold.transcript();
  return { rows, each: [...rows], run, usage, context, view };
}

function expectHeld(fold: TranscriptFold, before: ReturnType<typeof held>) {
  const now = fold.transcript();
  expect(now.rows).toBe(before.rows);
  now.rows.forEach((row, index) => expect(row).toBe(before.each[index]));
  expect(now.run).toBe(before.run);
  expect(now.usage).toBe(before.usage);
  expect(now.context).toBe(before.context);
  expect(now.view).toBe(before.view);
}

const fixtures = Object.entries(threadFixtures);

describe("a fold's fork", () => {
  for (const [name, events] of fixtures) {
    // Rows are named by their event, or by the reply or call they are.
    const ids = events.flatMap((event) => {
      const data = event.data as { messageId?: unknown; callId?: unknown };
      return [event.id, data.messageId, data.callId].filter((id) => typeof id === "string");
    });
    const whole = read(foldOf(events), ids);

    it(`${name}: leaves the fold it came from as it was, at every event`, () => {
      for (let at = 0; at <= events.length; at++) {
        const parent = foldOf(events.slice(0, at));
        const before = read(parent, ids);
        const holding = held(parent);
        const fork = parent.fork();
        for (const event of events.slice(at)) fork.add(event);
        expect(read(fork, ids)).toEqual(whole);
        expect(read(parent, ids)).toEqual(before);
        expectHeld(parent, holding);
      }
    });

    it(`${name}: folds as many forks of one fold apart, the fold itself going on too`, () => {
      for (let at = 0; at <= events.length; at++) {
        const parent = foldOf(events.slice(0, at));
        parent.transcript();
        const forks = [parent.fork(), parent.fork(), parent.fork()];
        // Each takes in the same events in turn, the first stopping halfway.
        const half = at + Math.floor((events.length - at) / 2);
        for (const [index, event] of events.slice(at).entries()) {
          if (at + index < half) forks[0]!.add(event);
          forks[1]!.add(event);
          forks[2]!.add(event);
          parent.add(event);
        }
        expect(read(forks[0]!, ids)).toEqual(read(foldOf(events.slice(0, half)), ids));
        expect(read(forks[1]!, ids)).toEqual(whole);
        expect(read(forks[2]!, ids)).toEqual(whole);
        expect(read(parent, ids)).toEqual(whole);
      }
    });

    it(`${name}: forks a fork, leaving both before it as they were`, () => {
      for (let at = 0; at <= events.length; at++) {
        const mid = at + Math.floor((events.length - at) / 2);
        const parent = foldOf(events.slice(0, at));
        const parentBefore = read(parent, ids);
        const parentHeld = held(parent);
        const child = parent.fork();
        for (const event of events.slice(at, mid)) child.add(event);
        const childBefore = read(child, ids);
        const childHeld = held(child);
        const grandchild = child.fork();
        for (const event of events.slice(mid)) grandchild.add(event);
        expect(read(grandchild, ids)).toEqual(whole);
        expect(read(child, ids)).toEqual(childBefore);
        expect(childBefore).toEqual(read(foldOf(events.slice(0, mid)), ids));
        expect(read(parent, ids)).toEqual(parentBefore);
        expectHeld(child, childHeld);
        expectHeld(parent, parentHeld);
      }
    });
  }
});
