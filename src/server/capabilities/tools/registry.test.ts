import { describe, expect, it } from "vite-plus/test";
import * as z from "zod";

import {
  canPostIn,
  canUse,
  NOBODY,
  OPEN,
  personOf,
  type Rule,
  ruleFor,
} from "@/server/policy/rules/index.ts";
import {
  type AnyToolSpec,
  type ToolRules,
  type Toolset,
  toolsShown as shownWith,
} from "./registry.ts";

const toolsShown = (
  now: Parameters<typeof shownWith>[0],
  person: Parameters<typeof shownWith>[1],
) => shownWith(now, person, canUse);

const spec = (name: string): AnyToolSpec => ({
  name,
  description: `Does ${name}`,
  input: z.object({}),
  risk: () => "normal",
  run: async () => ({ ok: true, value: null }),
});

const files: Toolset = {
  id: "files",
  title: "Files",
  source: "builtin",
  tools: [spec("files.read"), spec("files.write")],
};

// A member who can edit, one who only views, a guest who may message and one who may only read.
const member = personOf("ada", canPostIn({ via: "space", role: "messager" }), ["eng"]);
const viewer = personOf("vera", canPostIn({ via: "space", role: "viewer" }), []);
const guest = personOf(
  "gus",
  canPostIn({ via: "guest", spaceName: "Docs", role: "message", viaOrg: false }),
  [],
);
const reading = personOf(
  "rita",
  canPostIn({ via: "guest", spaceName: "Docs", role: "view", viaOrg: false }),
  [],
);

const some = (users: string[]): Rule => ({ ...NOBODY, use: "some", users });

// Rules by tool, the org's policy first and the space's extra rule on top, as rulesIn builds them.
const rulesOf =
  (byTool: Record<string, { rules: Rule[]; off?: boolean }>) =>
  (toolId: string): ToolRules => {
    const found = byTool[toolId];
    return { off: !!found?.off, rule: ruleFor(found?.rules ?? [OPEN]) };
  };

describe("toolsShown", () => {
  it("lets anyone who can post run an open tool", () => {
    const now = { sets: [files], rules: rulesOf({}) };
    expect(toolsShown(now, member).levels).toEqual({ "files.read": "run", "files.write": "run" });
    expect(toolsShown(now, guest).levels).toEqual({ "files.read": "run", "files.write": "run" });
  });

  it("asks approval of those who cannot post, member or guest", () => {
    const now = { sets: [files], rules: rulesOf({}) };
    expect(toolsShown(now, viewer).levels["files.read"]).toBe("approve");
    expect(toolsShown(now, reading).levels["files.read"]).toBe("approve");
  });

  it("follows the org's policy and the space's extra rule on top", () => {
    const now = {
      sets: [files],
      rules: rulesOf({
        "files.read": { rules: [some(["group:eng"])] },
        "files.write": { rules: [some(["group:eng"]), some(["user:gus"])] },
      }),
    };
    expect(toolsShown(now, member).levels).toEqual({
      "files.read": "run",
      "files.write": "approve",
    });
    expect(toolsShown(now, guest).levels).toEqual({
      "files.read": "approve",
      "files.write": "approve",
    });
  });

  it("lets nobody run a tool under a policy that is gone", () => {
    const now = { sets: [files], rules: rulesOf({ "files.write": { rules: [NOBODY] } }) };
    expect(toolsShown(now, member).levels["files.write"]).toBe("approve");
  });

  it("shows only the toolsets the space has on, each tool named with its toolset", () => {
    const shown = toolsShown({ sets: [], rules: rulesOf({}) }, member);
    expect(shown).toEqual({ levels: {}, definitions: [] });
    const { definitions } = toolsShown({ sets: [files], rules: rulesOf({}) }, member);
    expect(definitions.map((one) => [one.name, one.toolset])).toEqual([
      ["files.read", "Files"],
      ["files.write", "Files"],
    ]);
  });

  // A tool turned off on its own stays among the space's toolsets; its level follows its rule.
  it("judges a tool turned off by its rule", () => {
    const now = {
      sets: [files],
      rules: rulesOf({ "files.write": { rules: [OPEN], off: true } }),
    };
    expect(toolsShown(now, member).levels["files.write"]).toBe("run");
  });
});
