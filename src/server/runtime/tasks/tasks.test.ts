// A thread's task list as worked out from what was read of it: who has written, whom a task may be
// given to, and the list its reader sees.

import { describe, expect, it } from "vite-plus/test";

import type { HumanRow, TranscriptRow } from "@/shared/transcript.ts";

import { candidatesFrom, listFrom, type TaskRecord, writersFrom } from "./tasks.ts";

function wrote(userId: string, name?: string, handle?: string): TranscriptRow {
  return {
    kind: "human",
    id: `m-${userId}`,
    seq: 1,
    author: { kind: "user", userId, ...(name && { name }), ...(handle && { handle }) },
    postedAt: "2026-11-29T00:00:00.000Z",
    text: "hi",
    quiet: false,
  } as HumanRow;
}

const record: TaskRecord = {
  id: "t1",
  threadId: "th1",
  title: "Plan",
  status: "todo",
  assignee: { kind: "agent" },
  position: 0,
  createdBy: { kind: "agent", name: "Mage" },
  updatedBy: { kind: "agent", name: "Mage" },
  updatedAt: new Date("2026-11-29T00:00:00.000Z"),
  archivedAt: null,
};

describe("the writers of a thread", () => {
  it("are those who wrote, each once in the order they first wrote, named Someone without a name", () => {
    expect(
      writersFrom([
        wrote("u2", "Bo", "bo"),
        { kind: "agent" } as TranscriptRow,
        wrote("u1"),
        wrote("u2", "Bo again"),
      ]),
    ).toEqual([
      { userId: "u2", name: "Bo", handle: "bo" },
      { userId: "u1", name: "Someone" },
    ]);
  });
});

describe("whom a task may be given to", () => {
  it("is the agent, the live subagents and the writers who may post", () => {
    expect(
      candidatesFrom(
        "Mage",
        [{ threadId: "s1", name: "scout" }],
        [
          { userId: "u1", name: "Ada", handle: "ada" },
          { userId: "u2", name: "Bo" },
        ],
        new Set(["u2"]),
      ),
    ).toEqual([
      { kind: "agent", name: "Mage" },
      { kind: "subagent", threadId: "s1", name: "scout" },
      { kind: "person", userId: "u2", name: "Bo" },
    ]);
  });
});

describe("a list as its reader sees it", () => {
  const base = {
    records: [record],
    canEdit: true,
    shared: false,
    archived: false,
    live: [],
    candidates: [{ kind: "agent" as const, name: "Mage" }],
  };

  it("adds a reader who may post to whom a task may be given", () => {
    const list = listFrom({ ...base, reader: { userId: "u1", name: "Ada" } });
    expect(list.assignees).toEqual([
      { kind: "agent", name: "Mage" },
      { kind: "person", userId: "u1", name: "Ada" },
    ]);
    expect(list.tasks).toEqual([
      {
        id: "t1",
        title: "Plan",
        status: "todo",
        assignee: { kind: "agent" },
        order: 0,
        createdBy: { kind: "agent", name: "Mage" },
        updatedBy: { kind: "agent", name: "Mage" },
        updatedAt: "2026-11-29T00:00:00.000Z",
      },
    ]);
    expect(list.canEdit).toBe(true);
    expect(list).not.toHaveProperty("shared");
  });

  it("does not add a reader twice, nor one who may not post", () => {
    const ada = { kind: "person" as const, userId: "u1", name: "Ada" };
    expect(
      listFrom({ ...base, candidates: [...base.candidates, ada], reader: ada }).assignees,
    ).toHaveLength(2);
    expect(
      listFrom({ ...base, canEdit: false, reader: { userId: "u1", name: "Ada" } }).assignees,
    ).toEqual(base.candidates);
  });

  it("is read-only and gives nothing when archived, and says when it is shared", () => {
    const list = listFrom({
      ...base,
      archived: true,
      shared: true,
      reader: { userId: "u1", name: "Ada" },
    });
    expect(list.canEdit).toBe(false);
    expect(list.assignees).toEqual([]);
    expect(list.shared).toBe(true);
  });
});
