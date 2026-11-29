// The models an org can use: each of its connections' lists, kept for an hour, merged under refs of
// the form `<host>/<model id>` for a sign-in and `<connection id>/<model id>` for the rest, each
// with who makes it, the defaults new threads start with, chosen from them, and opening a model to
// stream a reply from through its connection, and the model that names threads: the org's choice,
// or a small model of its first connection that has one. A key, cloud credentials or a server is
// added, or changed, only once its host lists models with them; a change keeps the connection's
// refs, as they are named by its id. The agent reads and writes each model by an alias instead,
// `<connection slug>/<model id>`, worked out from the connections and resolved here to the ref,
// which is what threads store. Each connection's models can be turned off, and
// those it lists for the first time are turned on or not as the connection says; a model turned off
// is in no picker and does not reply.

import { ServiceError } from "@/server/platform/kernel/errors.ts";
import { withFiles } from "./attachments.ts";
import { pricingOf, takesImages } from "./model-data.ts";
import { pricedUsage } from "./usage.ts";
import type { Logger } from "@/server/platform/kernel/logger.ts";
import type { OrgSettings, OrgSettingStore } from "@/server/tenancy/orgs/index.ts";
import type { Signals } from "@/server/platform/sync/signals.ts";
import type { Space, SpaceStore } from "@/server/tenancy/spaces/index.ts";
import { connectionLabel, connectionName } from "@/shared/connections.ts";
import { type HostId, HOSTS, hostOf, isHost } from "@/shared/hosts.ts";
import { type MakerId, makerOf } from "@/shared/makers.ts";
import { type ModelPair, replyCandidates } from "@/shared/models.ts";
import type { ShownModel } from "@/shared/threads/list.ts";
import type { Effort } from "@/shared/threads/thread.ts";

import { connectionSlugs } from "./aliases.ts";
import type { Catalog, CatalogModel } from "./catalog.ts";
import {
  type Connection,
  type ConnectionStore,
  type Connections,
  type HostConnectionChange,
  type NewHostConnection,
  type Owner,
} from "./connections.ts";
import {
  ModelError,
  ModelTurnedOff,
  type ModelEvent,
  type ModelGateway,
  type ModelRequest,
  type ProviderProxy,
} from "./gateway.ts";
import { parseModelRef } from "@/shared/model-ref.ts";
import { filterAsync, findAsync } from "@/server/platform/kernel/async.ts";

export interface ModelChoice {
  enabled: boolean;
  firstSeenAt: Date;
}

export interface ModelChoiceStore {
  // Records the models of each connection's list not seen before, turned on or off as given, and
  // returns every model's choice by connection and model id, in one write and one read.
  sync(
    lists: { connectionId: string; modelIds: string[]; enableNew: boolean }[],
    now: Date,
  ): Promise<Map<string, Map<string, ModelChoice>>>;
  // Turns the models given on or off, recording those not seen before as first seen now.
  set(connectionId: string, modelIds: string[], enabled: boolean, now: Date): Promise<void>;
}

export interface Model extends CatalogModel {
  ref: string;
  // What the agent calls it: its connection's slug and its id.
  alias: string;
  connectionId: string;
  host: HostId;
  maker: MakerId | null;
  authKind: Connection["authKind"];
  // How people know the connection it comes through.
  connectionLabel: string;
  connectionName: string | null;
}

// A connection's model with whether people can pick it and when its list first had it.
export interface ConnectionModel extends Model {
  enabled: boolean;
  firstSeenAt: Date;
}

// Whether a model can reply: it is listed and on, turned off, or gone.
export interface ModelAvailability {
  ref: string;
  name: string;
  status: "ok" | "off" | "unavailable";
  // It takes images; known for a model that can reply.
  images?: boolean;
}

// The model a thread names, its own or the default it follows, and the one that replies instead
// while that cannot: the space's default, then the org's, then the first model still on; null
// when none can. The effort is the one that goes with the model used: with the first model still
// on, null for its usual effort.
export interface ReplyModel {
  chosen: ModelAvailability;
  used: ModelAvailability | null;
  effort: Effort | null;
}

// What a thread with no model or effort of its own follows.
export interface Defaults {
  model: string | null;
  effort: Effort | null;
}

export interface ModelList {
  models: Model[];
  // Models people turned off, which no picker offers.
  turnedOff: { ref: string; name: string; connectionId: string }[];
  // Connections whose list could not be read this time.
  errors: { connectionId: string; message: string }[];
}

// An org's connections and the models their lists have, as read once.
export interface OrgModelLists {
  connections: Pick<Connection, "id" | "authKind" | "host">[];
  list: ModelList;
}

export interface ModelsOptions {
  connections: ConnectionStore;
  // Reads each connection's token, renewed when it is about to expire, and adds connections.
  tokens: Pick<Connections, "withFreshToken" | "add" | "edit">;
  catalogs: Record<HostId, Catalog>;
  settings: OrgSettingStore;
  choices: ModelChoiceStore;
  // Finds the spaces that start threads on a model being turned off.
  spaces: Pick<SpaceStore, "withDefaultModel">;
  // Streams replies for the connections of each host.
  gateways: Record<HostId, ModelGateway>;
  // Tells the other instances a connection's list changed, and hears them tell it, so they drop it
  // before they next read the connection.
  signals?: Pick<Signals, "catalogChanged" | "onCatalogChanged" | "onGap">;
  logger: Logger;
  now?: () => Date;
  // The bytes of a file people's messages carry, null once they are gone; without it, models are
  // shown no files.
  files?: (id: string) => Promise<Uint8Array | null>;
}

// A model ready to stream a reply from, with its context window in tokens when known, and whether
// it takes images.
export interface OpenModel {
  contextWindow?: number;
  images?: boolean;
  stream(request: Omit<ModelRequest, "model">, signal: AbortSignal): AsyncIterable<ModelEvent>;
}

export type Models = ReturnType<typeof createModels>;

// An org's models as one request reads them: its spaces' defaults and their threads' reply models.
export interface OrgModels {
  defaults(space: Pick<Space, "defaultModel" | "defaultEffort">): Defaults;
  replyModel(
    space: Pick<Space, "defaultModel" | "defaultEffort">,
    own: ModelPair,
  ): Promise<ReplyModel | null>;
}

const CACHE_MS = 60 * 60 * 1000;

// A sign-in's models are named by its host, of which an org has one; the rest by the connection.
export function modelRef(connection: Pick<Connection, "id" | "authKind" | "host">, id: string) {
  return `${connection.authKind === "oauth" ? connection.host : connection.id}/${id}`;
}

// Whether a thread replying with this model may be given images: when its model takes them, and
// while no model can reply, when that is decided as it does.
export function replyTakesImages(reply: Pick<ReplyModel, "used"> | null) {
  return reply?.used ? !!reply.used.images : true;
}

// The one place that decides what a thread follows where it has no model or effort of its own: its
// space's defaults, then its org's.
export function defaultsOf(
  space: Pick<Space, "defaultModel" | "defaultEffort">,
  org: Pick<OrgSettings, "defaultModel" | "defaultEffort">,
): Defaults {
  return {
    model: space.defaultModel ?? org.defaultModel,
    effort: space.defaultEffort ?? org.defaultEffort,
  };
}

// The model a thread replies with, and its effort: the first of `replyCandidates` that can reply,
// or, when none can, the first of them, to fail saying why; null with none.
export function pickReply(
  candidates: { ref: string | null; effort: Effort | null }[],
  availability: (ref: string) => ModelAvailability,
): ReplyModel | null {
  let first: ReplyModel | null = null;
  const seen = new Set<string>();
  for (const { ref, effort } of candidates) {
    if (!ref || seen.has(ref)) continue;
    seen.add(ref);
    const found = availability(ref);
    first ??= { chosen: found, used: null, effort };
    if (found.status === "ok") return { chosen: first.chosen, used: found, effort };
  }
  return first;
}

// Whether a model takes images: as its list says, else as the vendored data says.
function imagesOf(host: HostId, id: string, listed?: { images?: boolean }): boolean {
  return listed?.images ?? takesImages(host, id);
}

// The connection of the org's that a ref's prefix names, or null.
function namedBy<C extends Pick<Connection, "id" | "authKind" | "host">>(
  connections: C[],
  prefix: string,
): C | null {
  return (
    connections.find((c) => (c.authKind === "oauth" ? c.host === prefix : c.id === prefix)) ?? null
  );
}

// Whether a ref names a model the org can use: ok, turned off, or gone (its provider or the model
// itself); a model of a provider whose list cannot be read is taken to be ok. Decided from the
// org's connections and their lists as read.
export function availabilityIn(
  { models, errors, turnedOff }: ModelList,
  connections: Pick<Connection, "id" | "authKind" | "host">[],
  ref: string,
): ModelAvailability {
  const found = models.find((model) => model.ref === ref);
  if (found) return { ref, name: found.name, status: "ok", images: !!found.images };
  const off = turnedOff.find((model) => model.ref === ref);
  if (off) return { ref, name: off.name, status: "off" };
  const { connectionId, modelId } = parseModelRef(ref);
  const connection = namedBy(connections, connectionId);
  const unread = !!connection && errors.some((e) => e.connectionId === connection.id);
  if (!unread) return { ref, name: modelId, status: "unavailable" };
  return { ref, name: modelId, status: "ok", images: imagesOf(connection.host, modelId) };
}

// The model and effort a thread with `own` replies with, from the org's connections and their
// lists as read; a thread that follows the defaults has neither of its own. When neither its own
// nor a default can reply, the first model still on, with its usual effort.
export function replyFrom(
  space: Pick<Space, "defaultModel" | "defaultEffort">,
  own: ModelPair,
  settings: Pick<OrgSettings, "defaultModel" | "defaultEffort">,
  { connections, list }: OrgModelLists,
): ReplyModel | null {
  const picked = pickReply(
    replyCandidates(
      own,
      { model: space.defaultModel, effort: space.defaultEffort },
      { model: settings.defaultModel, effort: settings.defaultEffort },
    ),
    (ref) => availabilityIn(list, connections, ref),
  );
  if (picked?.used) return picked;
  // The org default gone too: the first model still on, in the list's order.
  const first = list.models[0];
  if (!first) return picked;
  const used = { ref: first.ref, name: first.name, status: "ok" as const, images: !!first.images };
  return { chosen: picked?.chosen ?? used, used, effort: null };
}

export function createModels(options: ModelsOptions) {
  const { connections, tokens, catalogs, settings, choices, spaces, gateways, logger } = options;
  const now = options.now ?? (() => new Date());
  // Each connection's list, by connection, with its org, so one org's lists never drop another's,
  // and the connection's `updatedAt` it was read under.
  const cache = new Map<
    string,
    { orgId: string; at: number; version: number; models: CatalogModel[] }
  >();
  const keep = (orgId: string, id: string, updatedAt: Date, models: CatalogModel[]) =>
    cache.set(id, { orgId, at: now().getTime(), version: updatedAt.getTime(), models });
  // A list changed on another instance is read again here at its next use; after a gap in what
  // this instance heard, every list is. A signal missed without a gap is caught by the stamp on
  // the connection, which every use reads anyway.
  options.signals?.onCatalogChanged((connectionId) => cache.delete(connectionId));
  options.signals?.onGap(() => cache.clear());
  // The list kept for the connection as it now stands, none when it changed since.
  const keptFor = (connection: Connection) => {
    const cached = cache.get(connection.id);
    return cached?.version === connection.updatedAt.getTime() ? cached : undefined;
  };

  async function listOf(orgId: string, connection: Connection, refresh: boolean) {
    const { id, host } = connection;
    const cached = keptFor(connection);
    if (!refresh && cached && now().getTime() - cached.at < CACHE_MS) {
      return cached.models;
    }
    try {
      const models = await tokens.withFreshToken(orgId, id, (token) => catalogs[host].list(token));
      let updatedAt = connection.updatedAt;
      if (refresh) {
        updatedAt = (await connections.touch(id)) ?? updatedAt;
        // Told before it is kept, as this instance hears what it tells too.
        options.signals?.catalogChanged(id);
      }
      keep(orgId, id, updatedAt, models);
      return models;
    } catch (err) {
      if (err instanceof ServiceError) throw err;
      logger.warn({ err, host }, "model list failed");
      throw new ServiceError(502, `Could not read the ${hostOf(host).label} models. Try again.`);
    }
  }

  // Each connection's models with each one's choice, new ones recorded as the connection says.
  async function withChoices(
    lists: { connection: Connection; models: CatalogModel[]; slug: string }[],
  ): Promise<ConnectionModel[][]> {
    const synced = await choices.sync(
      lists.map(({ connection, models }) => ({
        connectionId: connection.id,
        modelIds: models.map((m) => m.id),
        enableNew: connection.autoEnableModels,
      })),
      now(),
    );
    return lists.map(({ connection, models, slug }) =>
      withChosen(connection, models, slug, synced.get(connection.id) ?? new Map()),
    );
  }

  function withChosen(
    connection: Connection,
    models: CatalogModel[],
    slug: string,
    chosen: Map<string, ModelChoice>,
  ): ConnectionModel[] {
    return models.map((model) => ({
      ...model,
      ...(imagesOf(connection.host, model.id, model) && { images: true }),
      ...(connection.authKind !== "oauth" &&
        pricingOf(connection.host, model.id) && {
          pricing: model.pricing ?? pricingOf(connection.host, model.id),
        }),
      ref: modelRef(connection, model.id),
      alias: `${slug}/${model.id}`,
      connectionId: connection.id,
      host: connection.host,
      maker: model.maker ?? makerOf(hostOf(connection.host), model.id),
      authKind: connection.authKind,
      connectionLabel: connectionLabel(connection),
      connectionName: connectionName(connection),
      enabled: chosen.get(model.id)?.enabled ?? connection.autoEnableModels,
      firstSeenAt: chosen.get(model.id)?.firstSeenAt ?? now(),
    }));
  }

  async function connectionIn(orgId: string, id: string) {
    const connection = await connections.find(orgId, id);
    if (!connection) throw new ServiceError(404, "Connection not found");
    return connection;
  }

  // The connection a ref names, or null.
  async function connectionOf(orgId: string, prefix: string) {
    return namedBy(await connections.list(orgId), prefix);
  }

  // The connection's slug among its org's.
  async function slugIn(orgId: string, connection: Connection) {
    return connectionSlugs(await connections.list(orgId)).get(connection.id) ?? connection.id;
  }

  // The ref a model is stored under, given that or its alias; what names no connection of the org
  // is given back as it is.
  async function canonicalRef(orgId: string, ref: string) {
    const { connectionId: prefix, modelId } = parseModelRef(ref);
    const list = await connections.list(orgId);
    if (!prefix || namedBy(list, prefix)) return ref;
    const slugs = connectionSlugs(list);
    const connection = list.find((c) => slugs.get(c.id) === prefix);
    return connection ? modelRef(connection, modelId) : ref;
  }

  // The alias of the model a ref or alias names; given back as it is when the org has no such
  // connection.
  async function aliasOf(orgId: string, ref: string) {
    const { connectionId: prefix, modelId } = parseModelRef(await canonicalRef(orgId, ref));
    const connection = await connectionOf(orgId, prefix);
    return connection ? `${await slugIn(orgId, connection)}/${modelId}` : ref;
  }

  // The one place that decides which models exist for an org.
  async function resolveModels(orgId: string, { refresh = false } = {}): Promise<ModelList> {
    return resolveFrom(orgId, await connections.list(orgId), refresh);
  }

  // The org's models, from its connections as read.
  async function resolveFrom(
    orgId: string,
    list: Connection[],
    refresh: boolean,
  ): Promise<ModelList> {
    const slugs = connectionSlugs(list);
    const ids = new Set(list.map((c) => c.id));
    for (const [id, cached] of cache) {
      if (cached.orgId === orgId && !ids.has(id)) cache.delete(id);
    }

    const results = await Promise.allSettled(list.map((c) => listOf(orgId, c, refresh)));
    const result: ModelList = { models: [], errors: [], turnedOff: [] };
    const read: { connection: Connection; models: CatalogModel[]; slug: string }[] = [];
    for (const [index, settled] of results.entries()) {
      const connection = list[index]!;
      const { id: connectionId } = connection;
      if (settled.status === "rejected") {
        const message = settled.reason instanceof Error ? settled.reason.message : "Failed";
        result.errors.push({ connectionId, message });
        continue;
      }
      read.push({
        connection,
        models: settled.value,
        slug: slugs.get(connectionId) ?? connectionId,
      });
    }
    for (const [index, models] of (await withChoices(read)).entries()) {
      const connectionId = read[index]!.connection.id;
      for (const { enabled, firstSeenAt: _seen, ...model } of models) {
        if (enabled) result.models.push(model);
        else result.turnedOff.push({ ref: model.ref, name: model.name, connectionId });
      }
    }
    return result;
  }

  // Every model of the connection, on or off, and whether new ones are turned on; reads the list
  // again when asked.
  async function connectionModels(orgId: string, id: string, { refresh = false } = {}) {
    const connection = await connectionIn(orgId, id);
    const list = await listOf(orgId, connection, refresh);
    const orgDefault = (await settings.get(orgId)).defaultModel;
    return {
      autoEnable: connection.autoEnableModels,
      models: (
        await withChoices([{ connection, models: list, slug: await slugIn(orgId, connection) }])
      )[0]!.map((model) => ({
        ...model,
        orgDefault: model.ref === orgDefault,
      })),
    };
  }

  // The org's connections and their lists, from one read of its connections.
  async function modelsOf(orgId: string): Promise<{ connections: Connection[]; list: ModelList }> {
    const list = await connections.list(orgId);
    return { connections: list, list: await resolveFrom(orgId, list, false) };
  }

  // Whether a ref names a model the org can use, as `availabilityIn` decides it.
  async function availability(orgId: string, ref: string): Promise<ModelAvailability> {
    const { connections: list, list: models } = await modelsOf(orgId);
    return availabilityIn(models, list, ref);
  }

  // The model and effort a thread with `own` replies with, as `replyFrom` picks it.
  async function replyModel(
    space: Pick<Space, "orgId" | "defaultModel" | "defaultEffort">,
    own: ModelPair,
  ): Promise<ReplyModel | null> {
    const org = await settings.get(space.orgId);
    return replyFrom(space, own, org, await modelsOf(space.orgId));
  }

  // What one request reads of an org's models, once: its settings, given when already read, and
  // its connections and their lists, read when first asked; for the defaults and the reply models
  // of its spaces' threads.
  async function inOrg(orgId: string, given?: OrgSettings): Promise<OrgModels> {
    const org = given ?? (await settings.get(orgId));
    let loaded: ReturnType<typeof modelsOf> | undefined;
    return {
      defaults: (space) => defaultsOf(space, org),
      replyModel: async (space, own) =>
        replyFrom(space, own, org, await (loaded ??= modelsOf(orgId))),
    };
  }

  // The model a ref names, through the org's connection it names. Rejects with a model error
  // when the ref names no model or the org has no such connection. A model its live list says
  // can think is asked for the effort requested, or medium; others are asked for none.
  // From the org's connections as read; with its models as read too, when given, so they are not
  // read again.
  async function openFrom(
    orgId: string,
    ref: string,
    list: Connection[],
    models?: ModelList,
  ): Promise<OpenModel> {
    const { connectionId: prefix, modelId: model } = parseModelRef(ref);
    if (!prefix || !model) throw new ModelError("model", `${ref} is not a model ref.`);
    const connection = namedBy(list, prefix);
    if (!connection) {
      const needs = isHost(prefix)
        ? `a ${HOSTS[prefix].label} connection`
        : "a connection that was removed";
      throw new ModelError("auth", `${ref} needs ${needs}. Add one in Model providers.`);
    }
    const listed = models
      ? listedIn(models, ref)
      : await (async () => {
          // A list that cannot be read leaves the model's reasoning unknown.
          const catalog = await listOf(orgId, connection, false).catch(() => []);
          const slug = connectionSlugs(list).get(connection.id) ?? connection.id;
          const [shown] = await withChoices([{ connection, models: catalog, slug }]);
          return shown!.find((m) => m.id === model);
        })();
    if (listed && !listed.enabled) throw new ModelTurnedOff(listed.name);
    const gateway = gateways[connection.host];
    const images = imagesOf(connection.host, model, listed);
    const load = options.files ?? (async () => null);
    return {
      ...(listed?.contextWindow && { contextWindow: listed.contextWindow }),
      ...(images && { images }),
      stream: async function* ({ effort, ...asked }, signal) {
        // Every request, from runs, compactions, titles, side questions and subagents alike, has
        // its files made ready for this model here.
        const request = await withFiles(asked, images, load);
        const pricing =
          connection.authKind === "oauth"
            ? undefined
            : (listed?.pricing ?? pricingOf(connection.host, model));
        for await (const event of streamFrom(
          gateway,
          orgId,
          connection.id,
          { ...request, model, ...(listed?.reasoning && { effort: effort ?? "medium" }) },
          signal,
        )) {
          yield event.type === "step-end"
            ? { ...event, usage: pricedUsage(event.usage, pricing) }
            : event;
        }
      },
    };
  }

  // The model as the org's lists read say, when on; refused when turned off.
  function listedIn({ models, turnedOff }: ModelList, ref: string) {
    const off = turnedOff.find((one) => one.ref === ref);
    if (off) throw new ModelTurnedOff(off.name);
    const on = models.find((one) => one.ref === ref);
    return on && { ...on, enabled: true };
  }

  // Throws unless the ref names a model the org can use right now.
  async function requireModel(orgId: string, ref: string) {
    const { models, errors } = await resolveModels(orgId);
    if (models.some((model) => model.ref === ref)) return;
    const unreadable = errors.length > 0 ? " Some connections could not be read." : "";
    throw new ServiceError(400, `${ref} is not a model this org can use.${unreadable}`);
  }

  // When the provider refuses the token before the reply begins, renews it once and asks again.
  async function* streamFrom(
    gateway: ModelGateway,
    orgId: string,
    connectionId: string,
    request: ModelRequest,
    signal: AbortSignal,
  ): AsyncIterable<ModelEvent> {
    // A connection that is gone, or whose sign-in cannot be renewed, fails as a sign-in would.
    const token = (force: boolean, refused?: string) =>
      tokens
        .withFreshToken(orgId, connectionId, (fresh) => Promise.resolve(fresh), {
          force,
          refused,
        })
        .catch((err: unknown) => {
          throw err instanceof ServiceError ? new ModelError("auth", err.message) : err;
        });
    let begun = false;
    const first = await token(false);
    try {
      for await (const event of gateway.stream(first, request, signal)) {
        begun = true;
        yield event;
      }
    } catch (err) {
      if (begun || !(err instanceof ModelError) || err.kind !== "auth" || signal.aborted) throw err;
      logger.info({ connectionId }, "token refused; renewing it");
      yield* gateway.stream(await token(true, first.access), request, signal);
    }
  }

  // The models the host lists with these details, or why it refused them.
  async function checked(
    host: HostId,
    input: Pick<NewHostConnection, "settings" | "secrets">,
    proxy: ProviderProxy | null,
  ) {
    const { apiKey = "", ...secrets } = input.secrets;
    let list: CatalogModel[];
    try {
      list = await catalogs[host].list({
        access: apiKey,
        accountId: null,
        proxy,
        settings: input.settings,
        secrets,
      });
    } catch (err) {
      logger.info({ err, host }, "connection refused");
      const said = err instanceof Error && err.message ? ` (${err.message})` : "";
      throw new ServiceError(400, `${hostOf(host).label} did not accept these details${said}.`);
    }
    if (list.length === 0) {
      throw new ServiceError(400, `${hostOf(host).label} lists no models; give their ids.`);
    }
    return list;
  }

  return {
    resolveModels,
    requireModel,
    canonicalRef,
    aliasOf,

    // Forgets the connection's list, as when where its requests go changed, on every instance.
    async invalidate(connectionId: string) {
      cache.delete(connectionId);
      await connections.touch(connectionId);
      options.signals?.catalogChanged(connectionId);
    },

    // Adds the connection once its host, or the proxy given for it, lists models with what it was
    // given, which become the connection's list.
    async add(owner: Owner, input: NewHostConnection): Promise<Connection> {
      const list = await checked(input.host, input, input.proxy ?? null);
      const connection = await tokens.add(owner, input);
      keep(owner.orgId, connection.id, connection.updatedAt, list);
      return connection;
    },

    // Changes the connection once its host, through its proxy, lists models with what it now
    // has, which become its list.
    async edit(owner: Owner, id: string, change: HostConnectionChange): Promise<Connection> {
      const { host } = await connectionIn(owner.orgId, id);
      const proxy = await tokens.withFreshToken(owner.orgId, id, (token) =>
        Promise.resolve(token.proxy),
      );
      const list = await checked(host, change, proxy);
      const connection = await tokens.edit(owner, id, change);
      keep(owner.orgId, id, connection.updatedAt, list);
      return connection;
    },

    async open(orgId: string, ref: string): Promise<OpenModel> {
      // Its connection, and the slug that connection goes by, from one read of the org's.
      return openFrom(orgId, ref, await connections.list(orgId));
    },

    // The model a thread with `own` replies with, as `replyModel` picks it, and a way to open it:
    // from one read of the org's connections and their lists for both. The org's settings are
    // read unless given.
    async pickReply(
      space: Pick<Space, "orgId" | "defaultModel" | "defaultEffort">,
      own: ModelPair,
      given?: Pick<OrgSettings, "defaultModel" | "defaultEffort">,
    ): Promise<{ picked: ReplyModel; open(): Promise<OpenModel> } | null> {
      const models = await modelsOf(space.orgId);
      const picked = replyFrom(space, own, given ?? (await settings.get(space.orgId)), models);
      if (!picked) return null;
      const ref = picked.used?.ref ?? picked.chosen.ref;
      return { picked, open: () => openFrom(space.orgId, ref, models.connections, models.list) };
    },

    connectionModels,
    modelsOf,
    availability,
    replyModel,

    // Turns models of the connection on or off, and sets whether new ones are turned on. The org's
    // default model stays on: asked alone, it is refused; among others, it is left on.
    // Threads and spaces keep a model turned off, and ask for another before they go on; spaces
    // that start threads on one are named.
    async setConnectionModels(
      orgId: string,
      id: string,
      change: { autoEnable?: boolean; set?: { ids: string[]; enabled: boolean } },
    ) {
      const connection = await connectionIn(orgId, id);
      let affected: { id: string; name: string }[] = [];
      if (change.set) {
        let { ids } = change.set;
        const { enabled } = change.set;
        if (!enabled) {
          const isDefault = async (modelId: string) =>
            modelRef(connection, modelId) === (await settings.get(orgId)).defaultModel;
          const kept = await findAsync(ids, isDefault);
          if (kept && ids.length === 1) {
            const name =
              (await listOf(orgId, connection, false).catch(() => [])).find((m) => m.id === kept)
                ?.name ?? kept;
            throw new ServiceError(
              409,
              `${name} is the organization's default model. Choose another default first.`,
            );
          }
          ids = await filterAsync(ids, async (modelId) => !(await isDefault(modelId)));
          const refs = ids.map((modelId) => modelRef(connection, modelId));
          affected = (await spaces.withDefaultModel(orgId, refs)).map((s) => ({
            id: s.id,
            name: s.name,
          }));
        }
        await choices.set(connection.id, ids, enabled, now());
      }
      if (change.autoEnable !== undefined) {
        await connections.setAutoEnableModels(connection.id, change.autoEnable);
      }
      return { ...(await connectionModels(orgId, id)), spacesUsingOff: affected };
    },

    async defaultModel(orgId: string): Promise<string | null> {
      return (await settings.get(orgId)).defaultModel;
    },

    async setDefaultModel(orgId: string, ref: string) {
      await requireModel(orgId, ref);
      await settings.setDefaultModel(orgId, ref);
    },

    async defaultEffort(orgId: string): Promise<Effort | null> {
      return (await settings.get(orgId)).defaultEffort;
    },

    // Null goes back to each model's usual effort.
    async setDefaultEffort(orgId: string, effort: Effort | null) {
      await settings.setDefaultEffort(orgId, effort);
    },

    // The org's models as lists show them, by ref: who makes each, the host and the connection it
    // comes through, null when the org has none such, and the name its last list gave it, else its
    // id. Reads the org's connections once and asks no host.
    async shownModels(orgId: string): Promise<(ref: string) => ShownModel> {
      const list = await connections.list(orgId);
      return (ref) => {
        const { connectionId: prefix, modelId: id } = parseModelRef(ref);
        const connection = namedBy(list, prefix);
        const listed = connection && keptFor(connection)?.models.find((m) => m.id === id);
        // A sign-in's ref names its host even after it is gone.
        const host = connection?.host ?? null;
        const hinted = host ?? (isHost(prefix) ? prefix : null);
        return {
          ref,
          name: listed?.name ?? id,
          maker: listed?.maker ?? makerOf(hinted && hostOf(hinted), id),
          host,
          connection: connection ? connectionLabel(connection) : null,
        };
      };
    },

    // Says a model in one line, given its ref or alias: the name its last list gave it, else its
    // id, and its connection by the name people gave it, else its host's; null for a model of no
    // connection of the org.
    async modelLabels(orgId: string): Promise<(ref: string) => Promise<string | null>> {
      const list = await connections.list(orgId);
      return async (given) => {
        const { connectionId: prefix, modelId } = parseModelRef(await canonicalRef(orgId, given));
        const connection = namedBy(list, prefix);
        if (!connection) return null;
        const listed = keptFor(connection)?.models.find((m) => m.id === modelId);
        const through = connectionName(connection) ?? hostOf(connection.host).label;
        return `${listed?.name ?? modelId} · ${through}`;
      };
    },

    inOrg,

    async defaults(
      space: Pick<Space, "orgId" | "defaultModel" | "defaultEffort">,
    ): Promise<Defaults> {
      return defaultsOf(space, await settings.get(space.orgId));
    },

    // The org's title model, null when it chooses automatically.
    async chosenTitleModel(orgId: string): Promise<string | null> {
      return (await settings.get(orgId)).titleModel;
    },

    // The title model for the first of the org's connections whose live list has it; null when
    // none does, and each thread is named with its own model.
    async automaticTitleModel(orgId: string): Promise<string | null> {
      const { models } = await resolveModels(orgId);
      for (const connection of await connections.list(orgId)) {
        const title = hostOf(connection.host).titleModel;
        const ref = title && modelRef(connection, title);
        if (ref && models.some((model) => model.ref === ref)) return ref;
      }
      return null;
    },

    // Null chooses automatically again.
    async setTitleModel(orgId: string, ref: string | null) {
      if (ref) await requireModel(orgId, ref);
      await settings.setTitleModel(orgId, ref);
    },
  };
}
