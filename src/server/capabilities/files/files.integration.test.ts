import { sql } from "drizzle-orm";
import { describe, expect, it } from "vite-plus/test";

import { createFiles } from "@/server/capabilities/files/service.ts";
import { createFileStore } from "@/server/capabilities/files/store.ts";
import { agentThread } from "@/server/app/testing/agent-thread.ts";
import { PNG, upload, uploaded } from "@/server/app/testing/files.ts";
import { setup, type Workspace } from "@/server/app/testing/workspace.ts";
import type { ThreadDetail } from "@/shared/threads/detail.ts";
import { waitingIn } from "@/shared/transcript.ts";

// Ada's space with a thread holding one of her files, Grace a viewer there, Hedy her guest and
// Joan in an org of her own.
async function threadWithFile(workspace = setup()) {
  const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
  const space = await workspace.yourSpace(ada.cookie);
  const thread = await workspace.createThread(ada.cookie, space.id, "// Engines");
  const file = await uploaded(workspace, ada.cookie);
  await workspace.files.attach(thread.id, ada.userId, [file.id]);
  const grace = await workspace.join(
    await workspace.signUp("Grace Hopper", "grace@example.com"),
    space.id,
    "viewer",
  );
  const hedy = await workspace.signUp("Hedy Lamarr", "hedy@example.com");
  const joan = await workspace.signUp("Joan Clarke", "joan@example.com");
  const invited = await workspace.api("POST", `/threads/${thread.id}/invites`, ada.cookie, {
    accessFor: "1d",
  });
  const token = ((await invited.json()) as { url: string }).url.split("/invite/")[1]!;
  await workspace.api("POST", "/invites/accept", hedy.cookie, { token });
  return { ...workspace, ada, grace, hedy, joan, space, thread, file };
}

function read(workspace: Workspace, cookie: string, threadId: string, fileId: string) {
  return workspace.app.request(`/api/v1/threads/${threadId}/files/${fileId}`, {
    headers: { Cookie: cookie },
  });
}

describe("uploading a file", () => {
  it("keeps an image as the type its bytes say, whatever was sent", async () => {
    const workspace = setup();
    const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
    const file = await uploaded(workspace, ada.cookie, "  shot.jpg ");
    expect(file).toEqual({
      id: file.id,
      mediaType: "image/png",
      name: "shot.jpg",
      size: PNG.length,
    });
    expect(workspace.storage!.objects!.get(`files/${file.id}`)).toEqual(PNG);
  });

  it("refuses one too large, one that is no image taken, and any while storage is off", async () => {
    const workspace = setup();
    const ada = await workspace.signUp("Ada Lovelace", "ada@example.com");
    const large = new Uint8Array(3_750_001);
    large.set(PNG);
    expect((await upload(workspace, ada.cookie, large)).status).toBe(413);
    const gif = new TextEncoder().encode("GIF89a....");
    expect((await upload(workspace, ada.cookie, gif)).status).toBe(415);
    expect(workspace.storage!.objects!.size).toBe(0);

    const off = setup({}, { storage: null });
    const grace = await off.signUp("Grace Hopper", "grace@example.com");
    expect((await upload(off, grace.cookie, PNG)).status).toBe(404);
    expect(off.files.enabled).toBe(false);
  });
});

describe("reading a file", () => {
  it("serves it to whoever may read its thread, as an image the browser never sniffs", async () => {
    const workspace = await threadWithFile();
    const { ada, grace, hedy, joan, thread, file } = workspace;
    const res = await read(workspace, grace.cookie, thread.id, file.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/png");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=31536000, immutable");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PNG);
    expect((await read(workspace, hedy.cookie, thread.id, file.id)).status).toBe(200);
    expect((await read(workspace, joan.cookie, thread.id, file.id)).status).toBe(404);

    await workspace.api("DELETE", `/threads/${thread.id}/guests/${hedy.userId}`, ada.cookie);
    expect((await read(workspace, hedy.cookie, thread.id, file.id)).status).toBe(410);
  });

  it("downloads under its own name, or one by its kind, to whoever may read its thread", async () => {
    const workspace = await threadWithFile();
    const { ada, hedy, joan, thread, file } = workspace;
    const download = (cookie: string, fileId = file.id) =>
      workspace.app.request(`/api/v1/threads/${thread.id}/files/${fileId}?download`, {
        headers: { Cookie: cookie },
      });
    const named = await download(hedy.cookie);
    expect(named.status).toBe(200);
    expect(named.headers.get("Content-Security-Policy")).toBe("sandbox; default-src 'none'");
    expect(named.headers.get("Content-Disposition")).toBe(
      `attachment; filename="pixel.png"; filename*=UTF-8''pixel.png`,
    );
    expect((await download(joan.cookie)).status).toBe(404);

    const odd = await uploaded(workspace, ada.cookie, `"Ünïcode" chart/v2's.png`);
    const unnamed = await uploaded(workspace, ada.cookie, "");
    await workspace.files.attach(thread.id, ada.userId, [odd.id, unnamed.id]);
    expect((await download(ada.cookie, odd.id)).headers.get("Content-Disposition")).toBe(
      `attachment; filename="_n_code chartv2's.png"; filename*=UTF-8''%C3%9Cn%C3%AFcode%20chartv2%27s.png`,
    );
    expect((await download(ada.cookie, unnamed.id)).headers.get("Content-Disposition")).toBe(
      `attachment; filename="image.png"; filename*=UTF-8''image.png`,
    );
    expect(
      (await read(workspace, ada.cookie, thread.id, odd.id)).headers.get("Content-Disposition"),
    ).toBe("inline");
  });

  it("serves a file only through a thread that holds it", async () => {
    const workspace = await threadWithFile();
    const { ada, space, file } = workspace;
    const other = await workspace.createThread(ada.cookie, space.id, "// Other");
    expect((await read(workspace, ada.cookie, other.id, file.id)).status).toBe(404);
  });

  it("says a file whose bytes are gone is not found", async () => {
    const workspace = await threadWithFile();
    const { ada, thread, file } = workspace;
    workspace.storage!.objects!.clear();
    expect((await read(workspace, ada.cookie, thread.id, file.id)).status).toBe(404);
    expect(await workspace.files.bytes(file.id)).toBeNull();
  });
});

describe("attaching files", () => {
  it("refuses another person's file and one a thread holds already", async () => {
    const workspace = await threadWithFile();
    const { ada, grace, space, file } = workspace;
    const other = await workspace.createThread(ada.cookie, space.id, "// Other");
    await expect(workspace.files.attach(other.id, ada.userId, [file.id])).rejects.toThrow();
    const graces = await uploaded(workspace, grace.cookie);
    await expect(workspace.files.attach(other.id, ada.userId, [graces.id])).rejects.toThrow();
    await expect(workspace.files.attach(other.id, ada.userId, ["missing"])).rejects.toThrow();
    const fresh = await uploaded(workspace, ada.cookie, "fresh.png");
    expect(await workspace.files.attach(other.id, ada.userId, [fresh.id])).toEqual([
      {
        type: "file",
        fileId: fresh.id,
        mediaType: "image/png",
        name: "fresh.png",
        size: PNG.length,
      },
    ]);
  });
});

describe("sweeping files", () => {
  it("keeps a file a thread comes to hold while the sweep runs", async () => {
    const workspace = await threadWithFile();
    const { ada, thread, db, storage, access } = workspace;
    const late = await uploaded(workspace, ada.cookie, "late.png");
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await db.execute(sql`update file set created_at = ${dayAgo} where id = ${late.id}`);
    const store = createFileStore(db);
    // The thread comes to hold the file between the sweep finding it and deleting it.
    const racing = {
      ...store,
      async unattachedBefore(before: Date, limit: number) {
        const found = await store.unattachedBefore(before, limit);
        await store.link(thread.id, found);
        return found;
      },
    };
    const files = createFiles({ store: racing, storage, access, logger: { warn() {} } });
    expect(await files.sweep()).toBe(0);
    expect(storage!.objects!.has(`files/${late.id}`)).toBe(true);
    expect((await read(workspace, ada.cookie, thread.id, late.id)).status).toBe(200);
  });

  it("deletes files no thread has held for a day, with their bytes", async () => {
    const workspace = await threadWithFile();
    const { ada, thread, file, files, storage } = workspace;
    const old = await uploaded(workspace, ada.cookie, "old.png");
    const fresh = await uploaded(workspace, ada.cookie, "fresh.png");
    const dayAgo = new Date(Date.now() - 25 * 60 * 60 * 1000);
    await workspace.db.execute(
      sql`update file set created_at = ${dayAgo} where id in (${old.id}, ${file.id})`,
    );
    expect(await files.sweep()).toBe(1);
    expect([...storage!.objects!.keys()].toSorted()).toEqual(
      [`files/${file.id}`, `files/${fresh.id}`].toSorted(),
    );

    // A thread deleted lets go of its files, which the next sweep takes.
    await workspace.api("DELETE", `/threads/${thread.id}`, ada.cookie);
    expect(await files.sweep()).toBe(1);
    expect([...storage!.objects!.keys()]).toEqual([`files/${fresh.id}`]);
  });
});

// A thread whose agent is busy with a first message until started, so what is posted next waits,
// with ways to post in it and read it back.
async function postingThread() {
  const t = await agentThread();
  await t.models.seeing(["codex/gpt-big"]);
  await t.post(t.ada, "Hello");
  async function send(who: { cookie: string }, body: object) {
    return t.api("POST", `/threads/${t.thread.id}/messages`, who.cookie, {
      mode: "queue",
      ...body,
    });
  }
  async function linked() {
    return (
      await t.db.execute<{ thread_id: string; file_id: string }>(
        sql`select thread_id, file_id from thread_file order by thread_id, file_id`,
      )
    ).rows;
  }
  async function detail(who: { cookie: string }) {
    const res = await t.api("GET", `/threads/${t.thread.id}`, who.cookie);
    expect(res.status).toBe(200);
    return (await res.json()) as ThreadDetail;
  }
  return { ...t, send, linked, detail };
}

describe("a message carrying files", () => {
  it("names them in its event, shows them on its row and has the thread hold them", async () => {
    const t = await postingThread();
    const file = await uploaded(t, t.ada.cookie, "chart.png");
    expect((await t.send(t.ada, { text: "Look", files: [file.id] })).status).toBe(202);
    const part = {
      type: "file",
      fileId: file.id,
      mediaType: "image/png",
      name: "chart.png",
      size: PNG.length,
    };
    const message = (await t.events()).findLast((event) => event.type === "message")!;
    expect(message.data).toMatchObject({ parts: [{ type: "text", text: "Look" }, part] });
    expect(waitingIn(await t.events()).messages[0]).toMatchObject({ text: "Look", files: [part] });
    expect(await t.linked()).toEqual([{ thread_id: t.thread.id, file_id: file.id }]);
    const waiting = (await t.detail(t.alan)).waiting.find((row) => row.kind === "human");
    expect(waiting).toMatchObject({ files: [part] });
  });

  it("may be an image alone, the thread named after the file", async () => {
    const t = await postingThread();
    const file = await uploaded(t, t.ada.cookie, "diagram.png");
    const res = await t.api("POST", `/spaces/${t.space.id}/threads`, t.ada.cookie, {
      files: [file.id],
    });
    expect(((await res.json()) as { title: string }).title).toBe("diagram.png");
    expect((await t.send(t.ada, { text: "  " })).status).toBe(400);
  });

  it("starts a thread with only an image", async () => {
    const t = await postingThread();
    const file = await uploaded(t, t.ada.cookie, "");
    const res = await t.api("POST", `/spaces/${t.space.id}/threads`, t.ada.cookie, {
      files: [file.id],
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { title: string }).title).toBe("Image");
  });

  it("refuses someone else's file and a command with files, posting nothing", async () => {
    const t = await postingThread();
    const graces = await uploaded(t, t.grace.cookie);
    expect((await t.send(t.ada, { text: "Mine?", files: [graces.id] })).status).toBe(400);
    const mine = await uploaded(t, t.ada.cookie);
    const command = { text: "/reload", files: [mine.id], command: { name: "reload", args: "" } };
    const refused = await t.send(t.ada, command);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "A command takes no images" });
    expect((await t.types()).filter((type) => type === "message")).toHaveLength(1);
    expect(await t.linked()).toEqual([]);
  });

  it("keeps its files when its waiting text changes and when it is edited", async () => {
    const t = await postingThread();
    const file = await uploaded(t, t.ada.cookie);
    const posted = await t.send(t.ada, { text: "Draft", files: [file.id] });
    const { id } = (await posted.json()) as { id: string };
    const path = `/threads/${t.thread.id}/messages/${id}`;
    expect((await t.api("PATCH", path, t.ada.cookie, { text: "Final" })).status).toBe(200);
    expect(waitingIn(await t.events()).messages[0]).toMatchObject({
      text: "Final",
      files: [expect.objectContaining({ fileId: file.id })],
    });

    await t.start();
    // The first run takes in both messages.
    (await t.model.next()).reply("Seen.");
    await t.worker.idle();
    const row = (await t.detail(t.ada)).rows.findLast((each) => each.kind === "human")!;
    expect(row).toMatchObject({ text: "Final", files: [{ fileId: file.id }] });
    const edit = { action: "edit", rowId: row.id, text: "Edited" };
    const history = `/threads/${t.thread.id}/history`;
    expect((await t.api("POST", history, t.ada.cookie, edit)).status).toBe(200);
    (await t.model.next()).reply("Seen again.");
    await t.worker.idle();
    const edited = (await t.detail(t.ada)).rows.findLast((each) => each.kind === "human")!;
    expect(edited).toMatchObject({ text: "Edited", files: [{ fileId: file.id }] });
  });

  it("goes with a fork, which keeps its images once the thread it came from is deleted", async () => {
    const t = await postingThread();
    const file = await uploaded(t, t.ada.cookie);
    await t.send(t.ada, { text: "Look", files: [file.id] });
    await t.start();
    // The first run takes in both messages.
    (await t.model.next()).reply("Seen.");
    await t.worker.idle();
    const reply = (await t.detail(t.ada)).rows.findLast((each) => each.kind === "agent")!;
    const res = await t.api("POST", `/threads/${t.thread.id}/fork`, t.ada.cookie, {
      rowId: reply.id,
    });
    expect(res.status).toBe(200);
    const fork = (await res.json()) as { id: string };
    expect(await t.linked()).toHaveLength(2);
    await t.api("DELETE", `/threads/${t.thread.id}`, t.ada.cookie);
    expect(await t.files.sweep(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000))).toBe(0);
    expect((await read(t, t.ada.cookie, fork.id, file.id)).status).toBe(200);
  });
});

describe("attaching to a model that takes no images", () => {
  it("is refused, posting nothing and leaving the file unattached", async () => {
    const t = await agentThread();
    const file = await uploaded(t, t.ada.cookie);
    const path = `/threads/${t.thread.id}/messages`;
    const refused = await t.api("POST", path, t.ada.cookie, { text: "Look", files: [file.id] });
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: "This model does not take images" });
    expect((await t.events()).some((event) => event.type === "message")).toBe(false);
    const linked = await t.db.execute(sql`select 1 from thread_file`);
    expect(linked.rows).toEqual([]);

    const started = await t.api("POST", `/spaces/${t.space.id}/threads`, t.ada.cookie, {
      files: [file.id],
    });
    expect(started.status).toBe(400);
  });

  it("is what the thread says its reader may not do, until its model takes images", async () => {
    const t = await agentThread();
    await t.models.seeing(["codex/gpt-eye"]);
    const can = async (cookie: string) => {
      const res = await t.api("GET", `/threads/${t.thread.id}`, cookie);
      return ((await res.json()) as ThreadDetail).can;
    };
    expect(await can(t.ada.cookie)).toMatchObject({ attach: false, attachOff: "model" });
    // A new thread's draft goes by whether the space's defaults reply with a model that takes them.
    const replyImages = async () => {
      const res = await t.api("GET", "/spaces", t.ada.cookie);
      const spaces = (await res.json()) as { id: string; replyImages: boolean }[];
      return spaces.find((space) => space.id === t.space.id)!.replyImages;
    };
    expect(await replyImages()).toBe(false);
    await t.api("PATCH", `/spaces/${t.space.id}/defaults`, t.ada.cookie, {
      model: "codex/gpt-eye",
    });
    expect(await replyImages()).toBe(true);
    const path = `/threads/${t.thread.id}`;
    await t.api("PATCH", path, t.ada.cookie, { model: "codex/gpt-eye" });
    const now = await can(t.ada.cookie);
    expect(now.attach).toBe(true);
    expect(now.attachOff).toBeUndefined();

    const viewer = await can(t.alan.cookie);
    expect(viewer.attach).toBe(false);
    expect(viewer.attachOff).toBeUndefined();

    const off = await agentThread({}, { storage: null });
    const res = await off.api("GET", `/threads/${off.thread.id}`, off.ada.cookie);
    const stored = ((await res.json()) as ThreadDetail).can;
    expect(stored.attach).toBe(false);
    expect(stored.attachOff).toBeUndefined();
  });
});

describe("a model reading a message's images", () => {
  it("is sent their bytes when it takes images", async () => {
    const t = await agentThread();
    await t.models.seeing(["codex/gpt-big"]);
    const file = await uploaded(t, t.ada.cookie, "chart.png");
    await t.api("POST", `/threads/${t.thread.id}/messages`, t.ada.cookie, { files: [file.id] });
    await t.start();
    const call = await t.model.next();
    expect(call.request.messages.at(-1)).toEqual({
      role: "user",
      text: expect.stringMatching(/^\[Ada Lovelace \(u:\w+\)\] $/),
      files: [
        { id: file.id, mediaType: "image/png", name: "chart.png", size: PNG.length, data: PNG },
      ],
    });
    call.reply("A chart.");
    await t.worker.idle();
  });

  it("reads a line saying an image is there once the thread's model takes none", async () => {
    const t = await agentThread();
    await t.models.seeing(["codex/gpt-big"]);
    await t.models.offer(["codex/gpt-small"]);
    const file = await uploaded(t, t.ada.cookie, "chart.png");
    const body = { text: "Look", files: [file.id] };
    await t.api("POST", `/threads/${t.thread.id}/messages`, t.ada.cookie, body);
    const path = `/threads/${t.thread.id}`;
    expect((await t.api("PATCH", path, t.ada.cookie, { model: "codex/gpt-small" })).status).toBe(
      200,
    );
    await t.start();
    const call = await t.model.next();
    expect(call.request.messages.at(-2)).toEqual({
      role: "user",
      text: expect.stringMatching(
        /^\[Ada Lovelace \(u:\w+\)\] Look\n\[Attached image: chart\.png \(not shown: this model does not take images\)\]$/,
      ),
    });
    call.reply("I cannot see it.");
    await t.worker.idle();
  });

  it("is listed as taking images from its host's list or from what Mage knows of it", async () => {
    const t = await agentThread();
    await t.models.seeing(["codex/gpt-eye"]);
    await t.models.offer(["claude/claude-fable-5", "claude/claude-unknown"]);
    const res = await t.api("GET", "/models", t.ada.cookie);
    const { models } = (await res.json()) as { models: { ref: string; images?: boolean }[] };
    const images = Object.fromEntries(models.map((model) => [model.ref, !!model.images]));
    expect(images).toMatchObject({
      "codex/gpt-big": false,
      "codex/gpt-eye": true,
      "claude/claude-fable-5": true,
      "claude/claude-unknown": false,
    });
  });
});

describe("an image a model gives back", () => {
  it("is kept as a file its reply names and its thread holds, a reply of only images shown", async () => {
    const t = await postingThread();
    await t.start();
    const call = await t.model.next();
    call.startStep();
    call.file(new Uint8Array(PNG));
    call.endStep();
    call.end();
    await t.worker.idle();

    const completed = (await t.events()).findLast((event) => event.type === "message.completed")!;
    const parts = (completed.data as { parts: { type: string; fileId?: string }[] }).parts;
    expect(parts).toEqual([
      { type: "file", fileId: expect.any(String), mediaType: "image/png", size: PNG.length },
    ]);
    const fileId = parts[0]!.fileId!;
    expect(await t.linked()).toEqual([{ thread_id: t.thread.id, file_id: fileId }]);
    const reply = (await t.detail(t.alan)).rows.findLast((row) => row.kind === "agent");
    expect(reply).toMatchObject({ text: "", files: [{ fileId }] });
    expect((await read(t, t.alan.cookie, t.thread.id, fileId)).status).toBe(200);
  });

  it("leaves out what is no image taken, and keeps nothing while storage is off", async () => {
    const t = await agentThread();
    expect(await t.files.keep([{ data: new TextEncoder().encode("GIF89a....") }])).toEqual([]);
    const large = new Uint8Array(3_750_001);
    large.set(PNG);
    const kept = await t.files.keep([{ data: large }, { data: new Uint8Array(PNG), name: "a" }]);
    expect(kept).toEqual([
      { type: "file", fileId: expect.any(String), mediaType: "image/png", name: "a", size: 70 },
    ]);
    const many = Array.from({ length: 12 }, () => ({ data: new Uint8Array(PNG) }));
    expect(await t.files.keep(many)).toHaveLength(10);
    // Kept but never held by a thread, they are swept with the rest.
    expect(await t.files.sweep(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000))).toBe(11);

    const off = await agentThread({}, { storage: null });
    expect(await off.files.keep([{ data: new Uint8Array(PNG) }])).toEqual([]);
  });

  it("keeps nothing when its records cannot be written, never throwing", async () => {
    const t = await agentThread();
    const store = createFileStore(t.db);
    const failing = createFiles({
      store: { ...store, insert: async () => Promise.reject(new Error("down")) },
      storage: t.storage!,
      access: t.access,
      logger: { warn: () => {} },
    });
    expect(await failing.keep([{ data: new Uint8Array(PNG) }])).toEqual([]);
  });

  it("of only images is read on later requests without an empty reply", async () => {
    const t = await postingThread();
    await t.start();
    const first = await t.model.next();
    first.startStep();
    first.file(new Uint8Array(PNG));
    first.endStep();
    first.end();
    await t.worker.idle();
    await t.post(t.ada, "And now?");
    const next = await t.model.next();
    expect(
      next.request.messages.filter((message) => message.role === "assistant" && !message.text),
    ).toEqual([]);
    expect(next.request.messages.at(-2)).toMatchObject({
      role: "user",
      text: "[Images from your reply]",
      files: [expect.objectContaining({ data: PNG })],
    });
    next.reply("Seen.");
    await t.worker.idle();
  });
});
