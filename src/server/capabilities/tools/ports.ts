// What the registry asks of tools' rules: whether a person may use a tool, approve or answer a
// call, and whether a call runs, runs on a vouch or waits. Policy's authority decides it and the
// app plugs it in; these are the shapes it decides with.

import type { Access } from "@/server/tenancy/scopes/index.ts";
import type { ToolRisk } from "@/shared/threads/events.ts";
import type { PolicyUse } from "@/shared/tools.ts";

// What a policy says: who uses its tools without approval, and who approves everyone else, by key.
export interface Rule {
  use: PolicyUse;
  users: readonly string[];
  approvers: readonly string[];
  independent: boolean;
}

// The one rule a tool is used under in a space, from the org's policy and the space's extra rule.
// Each list of keys must name a person for them to count: a user uses the tool directly only when
// every rule that limits its users names them, and approves only when every rule that asks for
// approval names them, so the lists are kept apart rather than merged, since keys name groups as
// well as people. No list at all means anyone who can post.
export interface ToolRule {
  use: PolicyUse;
  users: readonly (readonly string[])[];
  approvers: readonly (readonly string[])[];
  independent: boolean;
}

// A person as the rule sees them in one thread: whether they can post there, and the keys they
// answer to: their own, and those of the linked groups they are active in.
export interface Person {
  userId: string;
  canPost: boolean;
  keys: ReadonlySet<string>;
}

// A person's words the model read: where they sit in the thread, whether their writer can post
// now, and whether they may use the tool directly.
export interface Influence {
  seq: number;
  userId: string;
  canPost: boolean;
  canUse: boolean;
}

// A vouch: where it was given, who gave it, whether its giver may still approve, and for one given
// for now the call it was given on.
export interface Approval {
  atSeq: number;
  by: string;
  eligible: boolean;
  callId?: string;
}

// What becomes of a call: it runs on its own, runs on a vouch for now (given on the call named),
// or waits for a decision. One that runs with a person's own login says whose.
export type Decision =
  | { kind: "run"; runAs?: string }
  | { kind: "standing"; callId?: string; runAs?: string }
  | { kind: "wait" };

export interface Authority {
  // What applies to a tool with nothing set; in place of a policy that is gone; and to a tool that
  // asks by default while nothing is set on it.
  open: Rule;
  nobody: Rule;
  asking: Rule;
  // Whether someone who comes to the thread so may use its tools and approve calls.
  canPostIn: (access: Access | null) => boolean;
  personOf: (userId: string, canPost: boolean, groupIds: readonly string[]) => Person;
  ruleFor: (rules: readonly Rule[]) => ToolRule;
  canUse: (person: Person, rule: ToolRule) => boolean;
  // How strict the tool is under its rule.
  riskOf: (declared: ToolRisk, rule: ToolRule) => ToolRisk;
  mayApprove: (person: Person, rule: ToolRule, risk: ToolRisk, latest: string | null) => boolean;
  mayAnswer: (person: Person, rule: ToolRule, risk: ToolRisk, latest: string | null) => boolean;
  // Whether a vouch still holds, given who may still speak for it.
  holds: (
    approval: Approval,
    influence: readonly Influence[],
    maySpeak: (words: Influence) => boolean,
  ) => boolean;
  stillPosts: (words: Influence) => boolean;
  decide: (input: {
    declared: ToolRisk;
    rule: ToolRule;
    influence: readonly Influence[];
    standing: readonly Approval[];
    connected?: (userId: string) => boolean | Promise<boolean>;
  }) => Promise<Decision>;
}
