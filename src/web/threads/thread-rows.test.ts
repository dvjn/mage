import { describe, expect, it } from "vite-plus/test";

import type { ThreadDetail } from "@/shared/threads/detail.ts";
import { ROWS_PAGE, type ShownRow, type ToolRow } from "@/shared/threads/rows.ts";
import {
  rowsWithCallers,
  withChangedRows,
  withEarlier,
  withFreshRead,
  withLatestPage,
  withUpdate,
} from "@/web/threads/thread-rows.ts";
import { transcriptEntries } from "@/web/threads/transcript/entries.ts";

function row(order: number, seq = order + 1, text = `Note ${order}`): ShownRow {
  return {
    kind: "human",
    id: `r${order}`,
    order,
    seq,
    turn: null,
    author: { kind: "user", userId: "ada", name: "Ada Lovelace", former: false },
    postedAt: "2026-11-01T00:00:00.000Z",
    text,
    quiet: true,
  };
}

const range = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => row(from + i));

function detail(rows: ShownRow[], before: number | null, lastEventSeq = 0): ThreadDetail {
  return {
    thread: {
      id: "t1",
      spaceId: "s1",
      title: "Notes",
      untitled: false,
      model: null,
      effort: null,
      lastEventSeq: lastEventSeq || (rows.at(-1)?.seq ?? 0),
      createdAt: "2026-11-01T00:00:00.000Z",
      updatedAt: "2026-11-01T00:00:00.000Z",
    },
    access: { via: "space", role: "owner" },
    archived: false,
    agentName: "Agent",
    can: {
      post: true,
      attach: false,
      arrange: true,
      share: true,
      move: true,
      delete: true,
      follow: true,
      unfollow: true,
    },
    following: false,
    levels: {},
    tools: [],
    defaults: { model: null, effort: null },
    model: null,
    branch: { id: "t1", current: true },
    rows,
    before,
    newFrom: null,
    earlierUnread: 0,
    waiting: [],
    run: null,
    context: null,
  };
}

const orders = (rows: ShownRow[]) => rows.map((each) => each.order);

describe("withChangedRows", () => {
  it("replaces rows by id, adds newer ones in order, and leaves out those before the first", () => {
    const rows = range(10, 13);
    const merged = withChangedRows(rows, [row(14), row(11, 20, "Changed"), row(13), row(2)]);

    expect(orders(merged)).toEqual([10, 11, 12, 13, 14]);
    expect(merged[1]).toMatchObject({ text: "Changed", seq: 20 });
  });

  it("keeps a newer row, and lets the reader's parts of a row change without its seq", () => {
    const rows = [row(1, 9, "Newer")];

    expect(withChangedRows(rows, [row(1, 5, "Older")])[0]).toMatchObject({ text: "Newer" });
    expect(withChangedRows(rows, [row(1, 9, "Same seq")])[0]).toMatchObject({ text: "Same seq" });
    expect(withChangedRows(rows, [row(1, 9, "Same seq")], false)[0]).toMatchObject({
      text: "Newer",
    });
  });
});

describe("withUpdate", () => {
  it("takes the rows, waiting messages and run the stream sent, and the newest seq", () => {
    const shown = detail(range(0, 3), null);
    const run = { id: "run", createdAt: "2026-11-01T00:00:00.000Z", waiting: null };

    const updated = withUpdate(shown, {
      seq: 7,
      rows: [row(3, 7)],
      waiting: [],
      run,
      context: null,
    });

    expect(orders(updated.rows)).toEqual([0, 1, 2, 3]);
    expect(updated.run).toEqual(run);
    expect(updated.thread.lastEventSeq).toBe(7);
  });
});

describe("withEarlier", () => {
  it("puts the earlier page before the rows here", () => {
    const shown = detail(range(100, 200), 100);

    const more = withEarlier(shown, { rows: range(0, 100), before: null, earlierUnread: 0 });

    expect(orders(more.rows)).toEqual(range(0, 200).map((each) => each.order));
    expect(more.before).toBeNull();
  });
});

describe("withLatestPage", () => {
  it("cuts a long thread to its newest page, and says where it starts", () => {
    const cut = withLatestPage(detail(range(0, 200), 0));

    expect(cut.rows).toHaveLength(ROWS_PAGE);
    expect(cut.before).toBe(200 - ROWS_PAGE);
  });

  it("leaves a thread within a page as it is", () => {
    const short = detail(range(0, 5), null);

    expect(withLatestPage(short)).toBe(short);
  });
});

describe("withFreshRead", () => {
  it("keeps the earlier pages read and the live rows newer than the read", () => {
    const shown = detail([...range(50, 160), row(160, 170)], 50, 170);
    const fetched = detail(range(60, 160), 60);

    const merged = withFreshRead(fetched, shown);

    expect(orders(merged.rows)).toEqual(range(50, 161).map((each) => each.order));
    expect(merged.before).toBe(50);
    expect(merged.thread.lastEventSeq).toBe(170);
  });

  it("drops pages that no longer meet the newest rows", () => {
    const shown = detail(range(0, 100), null);
    const fetched = detail(range(300, 400), 300);

    const merged = withFreshRead(fetched, shown);

    expect(merged).toBe(fetched);
  });
});

describe("the calls above the rows", () => {
  const tool = (id: string, order: number, seq: number, parent?: string): ToolRow =>
    ({
      kind: "tool",
      id,
      order,
      seq,
      turn: { continued: true, model: null },
      runId: "run",
      messageId: "m",
      toolId: "fetch",
      title: "Fetch",
      toolset: null,
      input: {},
      risk: "normal",
      requestedAt: "2026-11-01T00:00:00.000Z",
      state: "ready",
      decision: null,
      output: null,
      ms: null,
      ...(parent && { parent: { id: parent, title: "Run script" }, depth: 1 }),
    }) as ToolRow;

  it("nest a call arriving live under its caller above the page, and change as it does", () => {
    const script = tool("script", 0, 1);
    const held = { ...detail([tool("a", 100, 101, "script")], 100), callers: [script] };
    const live = withUpdate(held, {
      seq: 102,
      rows: [tool("b", 101, 102, "script")],
      callers: [script],
      waiting: [],
      run: null,
      context: null,
    });
    const shown = rowsWithCallers(live.rows, live.callers);
    expect(shown.map((one) => one.id)).toEqual(["script", "a", "b"]);
    const entries = transcriptEntries(shown);
    expect(entries).toHaveLength(1);
    const [entry] = entries;
    expect(entry?.kind === "row" && entry.under?.map((one) => one.id)).toEqual(["a", "b"]);
    // The script ending changes it where it is kept, above the page.
    const ended = withUpdate(live, {
      seq: 103,
      rows: [{ ...script, seq: 103, state: "completed" }],
      waiting: [],
      run: null,
      context: null,
    });
    expect(ended.callers?.[0]).toMatchObject({ id: "script", state: "completed" });
    expect(ended.rows.map((one) => one.id)).toEqual(["a", "b"]);
  });
});
