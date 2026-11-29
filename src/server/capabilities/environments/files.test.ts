import { describe, expect, test } from "vite-plus/test";

import { listedOf, READ_LIMIT, readResultOf, replaced, searchArgs } from "./files.ts";

// What the read script prints for a file: its path and line count, then the lines asked for.
const printed = (total: number, lines: string) =>
  Buffer.concat([Buffer.from(`/home/ws-a/f.txt\0${total}\0`), Buffer.from(lines)]);

describe("a read", () => {
  test("numbers the lines from the first asked for, and says when more are left", () => {
    expect(readResultOf(printed(5, "c\nd\n"), { offset: 3, over: false })).toEqual({
      path: "/home/ws-a/f.txt",
      content: "3\tc\n4\td",
      first_line: 3,
      total_lines: 5,
      truncated: true,
    });
    expect(readResultOf(printed(2, "a\nb\n"), { offset: 1, over: false })).toMatchObject({
      content: "1\ta\n2\tb",
      truncated: false,
    });
  });

  test("of an empty file gives nothing", () => {
    expect(readResultOf(printed(0, ""), { offset: 1, over: false })).toMatchObject({
      content: "",
      total_lines: 0,
      truncated: false,
    });
  });

  test("cuts long lines, and the whole at a line end", () => {
    const long = `${"x".repeat(3000)}\n`;
    const one = readResultOf(printed(1, long), { offset: 1, over: false });
    expect(one).toMatchObject({ content: `1\t${"x".repeat(2000)}`, truncated: false });

    const many = Array.from({ length: 100 }, () => long).join("");
    const cut = readResultOf(printed(100, many), { offset: 1, over: true }) as {
      content: string;
      truncated: boolean;
    };
    expect(Buffer.byteLength(cut.content)).toBeLessThanOrEqual(READ_LIMIT);
    expect(cut.content.split("\n").every((line) => line.endsWith("x".repeat(2000)))).toBe(true);
    expect(cut.truncated).toBe(true);
  });

  test("of a binary file, or past the end, is told apart", () => {
    expect(readResultOf(printed(1, "a\0b\n"), { offset: 1, over: false })).toEqual({
      binary: "/home/ws-a/f.txt",
    });
    expect(readResultOf(printed(3, ""), { offset: 9, over: false })).toEqual({
      past: 3,
      path: "/home/ws-a/f.txt",
    });
  });
});

describe("an edit's replacement", () => {
  test("replaces text found once", () => {
    expect(replaced("a b c", "b", "B", false)).toEqual({ text: "a B c", count: 1 });
  });

  test("is refused for text not found, found many times, or replaced by itself", () => {
    expect(replaced("a b c", "z", "Z", false)).toEqual({ error: "missing", count: 0 });
    expect(replaced("b b", "b", "B", false)).toEqual({ error: "many", count: 2 });
    expect(replaced("b", "b", "b", true)).toMatchObject({ error: "same" });
  });

  test("replaces every time when asked", () => {
    expect(replaced("b b b", "b", "B", true)).toEqual({ text: "B B B", count: 3 });
  });

  test("takes the new text as it is", () => {
    expect(replaced("price", "price", "$& $1 $$", false)).toEqual({
      text: "$& $1 $$",
      count: 1,
    });
  });
});

describe("search", () => {
  test("keeps up to the limit, each line cut, and says more were found", () => {
    const out = Buffer.from(`a:1:${"y".repeat(600)}\nb:2:z\nc:3:z\n`);
    expect(listedOf(out, 2)).toEqual({
      items: [`a:1:${"y".repeat(496)}`, "b:2:z"],
      truncated: true,
    });
    expect(listedOf(Buffer.alloc(0), 2)).toEqual({ items: [], truncated: false });
  });

  test("gives the script the path first, and empty words for what is not given", () => {
    expect(searchArgs({ pattern: "x", limit: 5 })).toEqual(["", "x", "", "", "5"]);
  });
});
