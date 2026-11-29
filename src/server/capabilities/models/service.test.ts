import { describe, expect, it } from "vite-plus/test";

import { replyCandidates } from "@/shared/models.ts";

import {
  availabilityIn,
  pickReply,
  replyFrom,
  type Model,
  type ModelAvailability,
  type ModelList,
} from "./service.ts";

const key = { id: "k1", authKind: "api_key", host: "anthropic" } as const;
const signIn = { id: "c1", authKind: "oauth", host: "codex" } as const;
const connections = [key, signIn];

function model(ref: string, images = false): Model {
  const [, id = ref] = ref.split("/");
  return {
    id,
    name: `Name ${id}`,
    ref,
    alias: ref,
    connectionId: "k1",
    host: "anthropic",
    maker: null,
    authKind: "api_key",
    connectionLabel: "Anthropic",
    connectionName: null,
    ...(images && { images: true }),
  };
}

function listOf(change: Partial<ModelList> = {}): ModelList {
  return {
    models: [model("k1/on", true), model("k1/plain")],
    turnedOff: [{ ref: "k1/off", name: "Name off", connectionId: "k1" }],
    errors: [],
    ...change,
  };
}

describe("whether a model can reply", () => {
  it("is ok when listed and on, with whether it takes images", () => {
    expect(availabilityIn(listOf(), connections, "k1/on")).toEqual({
      ref: "k1/on",
      name: "Name on",
      status: "ok",
      images: true,
    });
    expect(availabilityIn(listOf(), connections, "k1/plain")).toMatchObject({ images: false });
  });

  it("is off when turned off", () => {
    expect(availabilityIn(listOf(), connections, "k1/off")).toEqual({
      ref: "k1/off",
      name: "Name off",
      status: "off",
    });
  });

  it("is unavailable when its connection's list lacks it, or no connection names it", () => {
    expect(availabilityIn(listOf(), connections, "k1/gone")).toEqual({
      ref: "k1/gone",
      name: "gone",
      status: "unavailable",
    });
    expect(availabilityIn(listOf(), connections, "removed/x").status).toBe("unavailable");
  });

  it("is ok when its connection's list could not be read", () => {
    const list = listOf({ errors: [{ connectionId: "c1", message: "Failed" }] });
    expect(availabilityIn(list, connections, "codex/gpt-5")).toMatchObject({
      ref: "codex/gpt-5",
      name: "gpt-5",
      status: "ok",
    });
    // Another connection's failure leaves a missing model gone.
    expect(availabilityIn(list, connections, "k1/gone").status).toBe("unavailable");
  });
});

describe("picking the model a thread replies with", () => {
  const thread = { model: "a/own", effort: "high" as const };
  const space = { model: "a/space", effort: "medium" as const };
  const org = { model: "a/org", effort: "low" as const };
  const status =
    (off: string[]) =>
    (ref: string): ModelAvailability => ({
      ref,
      name: ref,
      status: off.includes(ref) ? "off" : "ok",
    });
  const candidates = replyCandidates(thread, space, org);

  it("falls back together to the first that can reply", () => {
    expect(pickReply(candidates, status([]))).toMatchObject({
      chosen: { ref: "a/own" },
      used: { ref: "a/own" },
      effort: "high",
    });
    expect(pickReply(candidates, status(["a/own"]))).toMatchObject({
      chosen: { ref: "a/own" },
      used: { ref: "a/space" },
      effort: "medium",
    });
    expect(pickReply(candidates, status(["a/own", "a/space"]))).toMatchObject({
      used: { ref: "a/org" },
      effort: "low",
    });
    expect(pickReply(candidates, status(["a/own", "a/space", "a/org"]))).toMatchObject({
      chosen: { ref: "a/own" },
      used: null,
      effort: "high",
    });
  });

  it("asks once per model and is null with none", () => {
    const asked: string[] = [];
    const same = replyCandidates({ model: null, effort: null }, space, {
      model: "a/space",
      effort: null,
    });
    pickReply(same, (ref) => {
      asked.push(ref);
      return { ref, name: ref, status: "off" };
    });
    expect(asked).toEqual(["a/space"]);
    const none = replyCandidates(
      { model: null, effort: null },
      { model: null, effort: null },
      {
        model: null,
        effort: null,
      },
    );
    expect(pickReply(none, status([]))).toBeNull();
  });
});

describe("the model a thread replies with, from the org's lists", () => {
  const models = { connections, list: listOf() };
  const noDefaults = { defaultModel: null, defaultEffort: null };
  const orgDefault = { defaultModel: "k1/plain", defaultEffort: "low" as const };

  it("is its own model while on", () => {
    expect(replyFrom(noDefaults, { model: "k1/on", effort: "high" }, orgDefault, models)).toEqual({
      chosen: { ref: "k1/on", name: "Name on", status: "ok", images: true },
      used: { ref: "k1/on", name: "Name on", status: "ok", images: true },
      effort: "high",
    });
  });

  it("is its own model while its connection's list cannot be read", () => {
    const unread = {
      connections,
      list: listOf({ errors: [{ connectionId: "c1", message: "x" }] }),
    };
    expect(
      replyFrom(noDefaults, { model: "codex/gpt-5", effort: null }, orgDefault, unread)?.used,
    ).toMatchObject({ ref: "codex/gpt-5", status: "ok" });
  });

  it("is the space's default when its own is off or gone", () => {
    const space = { defaultModel: "k1/on", defaultEffort: "medium" as const };
    expect(replyFrom(space, { model: "k1/off", effort: "high" }, orgDefault, models)).toMatchObject(
      {
        chosen: { ref: "k1/off", status: "off" },
        used: { ref: "k1/on" },
        effort: "medium",
      },
    );
    expect(replyFrom(space, { model: "k1/gone", effort: null }, orgDefault, models)).toMatchObject({
      chosen: { ref: "k1/gone", status: "unavailable" },
      used: { ref: "k1/on" },
    });
  });

  it("is the org's default when the space has none", () => {
    expect(
      replyFrom(noDefaults, { model: "k1/off", effort: null }, orgDefault, models),
    ).toMatchObject({
      chosen: { ref: "k1/off" },
      used: { ref: "k1/plain" },
      effort: "low",
    });
    // A thread that follows the defaults has the org's as its own.
    expect(replyFrom(noDefaults, { model: null, effort: null }, orgDefault, models)).toMatchObject({
      chosen: { ref: "k1/plain" },
      used: { ref: "k1/plain" },
      effort: "low",
    });
  });

  it("is the first model still on, with its usual effort, when no default can reply", () => {
    const gone = { defaultModel: "k1/gone", defaultEffort: "high" as const };
    expect(replyFrom(noDefaults, { model: "k1/off", effort: "low" }, gone, models)).toEqual({
      chosen: { ref: "k1/off", name: "Name off", status: "off" },
      used: { ref: "k1/on", name: "Name on", status: "ok", images: true },
      effort: null,
    });
    // With nothing named at all, that model is the one chosen too.
    expect(replyFrom(noDefaults, { model: null, effort: null }, noDefaults, models)).toMatchObject({
      chosen: { ref: "k1/on" },
      used: { ref: "k1/on" },
      effort: null,
    });
  });

  it("cannot reply when no model is on", () => {
    const empty = { connections, list: listOf({ models: [] }) };
    expect(replyFrom(noDefaults, { model: "k1/off", effort: "low" }, noDefaults, empty)).toEqual({
      chosen: { ref: "k1/off", name: "Name off", status: "off" },
      used: null,
      effort: "low",
    });
    expect(replyFrom(noDefaults, { model: null, effort: null }, noDefaults, empty)).toBeNull();
  });
});
