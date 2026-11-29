// The subsystem ranks, checked over every server import. An import that reaches a higher rank is
// allowed only while it is listed in subsystems.exceptions.json, and the list only shrinks: a
// listed import that no longer occurs fails too, so it leaves the list with the change that fixed
// it. Runtime cycles between subsystems are listed the same way. Another subsystem's module is
// reached through its index.ts, but for its tables and routes; table files and tests may reach
// past it.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import exceptions from "./app/subsystems.exceptions.json" with { type: "json" };
import { type Subsystem, subsystems } from "./app/subsystems.ts";

// Imports grouped as the exceptions list them: "from → to", then the importing file, then what it
// imports.
type Listed = Record<string, Record<string, string[]>>;

interface Import {
  from: string;
  to: string;
  // An `import type` or `export type`, which the build erases. `import { type A }` keeps the
  // module load under verbatimModuleSyntax, so it counts as runtime.
  typeOnly: boolean;
}

const root = import.meta.dirname;

const files = readdirSync(root, { recursive: true, encoding: "utf8" })
  .map((file) => file.split(path.sep).join("/"))
  .filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.includes("/migrations/"),
  )
  .sort();

// The longest table path that holds the file.
function subsystemOf(file: string): Subsystem | undefined {
  let found: { subsystem: Subsystem; length: number } | undefined;
  for (const subsystem of subsystems) {
    for (const held of subsystem.paths) {
      if ((file === held || file.startsWith(`${held}/`)) && held.length > (found?.length ?? 0)) {
        found = { subsystem, length: held.length };
      }
    }
  }
  return found?.subsystem;
}

// Static imports and re-exports, side-effect imports and dynamic imports, spelled as the formatter
// writes them.
const importPattern =
  /^\s*(?:import|export)\s+(type\s+)?[^;]*?\bfrom\s*"([^"]+)"|^\s*import\s*"([^"]+)"|\bimport\(\s*"([^"]+)"\s*\)/gm;

// Each import of server code, as a path relative to src/server.
function importsOf(file: string): Import[] {
  const source = readFileSync(path.join(root, file), "utf8");
  return [...source.matchAll(importPattern)].flatMap((match) => {
    const specifier = match[2] ?? match[3] ?? match[4]!;
    const to = specifier.startsWith("@/server/")
      ? specifier.slice("@/server/".length)
      : specifier.startsWith(".")
        ? path.posix.join(path.posix.dirname(file), specifier)
        : undefined;
    if (to === undefined || to.startsWith("../")) return [];
    return [{ from: file, to, typeOnly: match[1] !== undefined }];
  });
}

const isTable = (file: string) => path.posix.basename(file) === "schema.ts";

// A module is a folder in its subsystem's folder, or a file there alone. A subsystem folder with an
// index.ts of its own is one module for the files it holds directly.
function moduleOf(file: string): string {
  const [subsystem, name, ...deeper] = file.split("/");
  if (deeper.length > 0) return `${subsystem}/${name}`;
  return existsSync(path.join(root, subsystem!, "index.ts")) ? subsystem! : file;
}

// Imports between subsystems, leaving out those between table files, which may meet across ranks
// (foreign keys, migrations).
const crossings = files.flatMap(importsOf).filter((entry) => {
  if (isTable(entry.from) && isTable(entry.to)) return false;
  return subsystemOf(entry.from) !== subsystemOf(entry.to);
});

const rankOf = (file: string) => subsystemOf(file)!.rank;
const upward = crossings.filter((entry) => rankOf(entry.to) > rankOf(entry.from));

function listed(entries: Import[]): Listed {
  const grouped: Listed = {};
  for (const { from, to } of entries) {
    const pair = `${subsystemOf(from)!.name} → ${subsystemOf(to)!.name}`;
    const targets = ((grouped[pair] ??= {})[from] ??= []);
    if (!targets.includes(to)) targets.push(to);
  }
  return grouped;
}

function lines(grouped: Listed): Set<string> {
  return new Set(
    Object.entries(grouped).flatMap(([pair, byFile]) =>
      Object.entries(byFile).flatMap(([from, targets]) =>
        targets.map((to) => `${pair}: ${from} imports ${to}`),
      ),
    ),
  );
}

// What occurs that the list lacks, and what the list holds that no longer occurs.
function difference(actual: Listed, allowed: Listed) {
  const occurs = lines(actual);
  const kept = lines(allowed);
  return {
    unlisted: [...occurs].filter((line) => !kept.has(line)),
    gone: [...kept].filter((line) => !occurs.has(line)),
  };
}

describe("subsystems", () => {
  it("hold every server file", () => {
    expect(files.filter((file) => !subsystemOf(file))).toEqual([]);
  });

  it("name only paths that exist", () => {
    const missing = subsystems
      .flatMap((subsystem) => subsystem.paths)
      .filter((held) => !existsSync(path.join(root, held)));
    expect(missing).toEqual([]);
  });

  it("import no higher rank but the listed exceptions, each of which still occurs", () => {
    expect(difference(listed(upward), exceptions.upward)).toEqual({ unlisted: [], gone: [] });
  });

  it("form no runtime cycle but the listed ones, each of which still occurs", () => {
    const runtime = crossings.filter((entry) => !entry.typeOnly);
    const reaches = new Map<string, Set<string>>();
    for (const { from, to } of runtime) {
      const name = subsystemOf(from)!.name;
      reaches.set(name, (reaches.get(name) ?? new Set()).add(subsystemOf(to)!.name));
    }
    // Whether a runtime path leads from one subsystem to another.
    function leads(start: string, goal: string): boolean {
      const seen = new Set([start]);
      const open = [start];
      for (let at = open.pop(); at !== undefined; at = open.pop()) {
        for (const next of reaches.get(at) ?? []) {
          if (next === goal) return true;
          if (!seen.has(next)) {
            seen.add(next);
            open.push(next);
          }
        }
      }
      return false;
    }
    // A runtime import up a rank closes a cycle when the higher subsystem leads back down to it.
    const closing = runtime.filter(
      (entry) =>
        rankOf(entry.to) > rankOf(entry.from) &&
        leads(subsystemOf(entry.to)!.name, subsystemOf(entry.from)!.name),
    );
    expect(difference(listed(closing), exceptions.cycles)).toEqual({ unlisted: [], gone: [] });
  });

  it("reach another subsystem's modules through their index.ts", () => {
    const behind = crossings.filter(({ from, to }) => {
      if (isTable(from)) return false;
      const module = moduleOf(to);
      return (
        to !== module &&
        to !== `${module}/index.ts` &&
        !["schema.ts", "routes.ts"].includes(path.posix.basename(to))
      );
    });
    expect(behind.map(({ from, to }) => `${from} imports ${to}`)).toEqual([]);
  });
});
