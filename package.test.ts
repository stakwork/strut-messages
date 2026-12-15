/**
 * stadeum/messages on a strut server, the way it runs on a box: installed from
 * this directory (`file:`) into a strut started in this process from a
 * checkout of stakwork/strut (`STRUT_DIR`, default `../strut`, with its
 * install), on a LadybugDB file. Then driven as it is used: the Sphinx daemon
 * hands over a tribe's messages with its host key on `POST /mcp`, and the
 * app's page reads them back.
 *
 *   STRUT_DIR=../strut npm test
 *
 * On Neo4j, as a Stadeum box runs it, against a throwaway server:
 *
 *   MESSAGES_TEST_NEO4J_URI=bolt://localhost:7690 MESSAGES_TEST_NEO4J_PASSWORD=… STRUT_DIR=../strut npm test
 *
 * It writes into the server's default namespace, so give it an empty one.
 */
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const STRUT = resolve(process.env["STRUT_DIR"] ?? "../strut");
for (const k of ["GITHUB_TOKEN", "GH_TOKEN"]) delete process.env[k];
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const from = async <T = any>(path: string): Promise<T> => (await import(pathToFileURL(join(STRUT, "src", path)).href)) as T;

const HERE = resolve(".");
const APP = "stadeum/messages/messages";
const LOG = "stadeum/messages/log";
const KEY = `key-${randomBytes(8).toString("hex")}`;
const SPHINX = `sphinx-${randomBytes(8).toString("hex")}`;
/** The daemon's own account, and a tribe's key. */
const DAEMON = `02${"ab".repeat(32)}`;
const TRIBE = `03${"cd".repeat(32)}`;
/** Two people in the tribe: Alice linked her account before the first batch, Bob after it. */
const ALICE = `02${"ef".repeat(32)}`;
const BOB = `03${"12".repeat(32)}`;

/** One tribe's batch, as the daemon maps its log (stakwork/sphinx wasm/daemon). */
const batch = {
  channel: TRIBE,
  channel_name: "Launch crew",
  messages: [
    { id: "m1", at: "2026-12-15T10:00:00.000Z", text: "When do we ship?", sender_name: "Alice", sender: ALICE },
    { id: "m2", at: "2026-12-15T10:01:00.000Z", text: "Friday, if the review is done.", sender_name: "Bob", sender: BOB, reply_to: "m1", thread: "m1" },
    { id: "m3", at: "2026-12-15T10:02:00Z", text: "(joined)", sender_name: "Cy", kind: "join" },
  ],
};

describe("stadeum/messages", () => {
  const saved = { api: process.env["STRUT_API_KEY"], hosts: process.env["STRUT_HOST_KEYS"] };
  let root = "";
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let strut: any, tools: any, store: any, graph: any;
  let appIdentity: (name: string, version: string) => string;
  let appVersion = "";

  /** The daemon's call: `step_run` on the app's tool with the host key, as its own account. */
  const host = async (config: unknown, type = LOG) => {
    const res = await strut.app.request("/mcp", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${SPHINX}`, "x-strut-account": `sphinx:${DAEMON}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "step_run", arguments: { app: APP, type, config } } }),
    });
    const raw = await res.text();
    const json = (s: string | undefined) => {
      try {
        return s ? JSON.parse(s) : undefined;
      } catch {
        return undefined;
      }
    };
    const text = json(raw)?.result?.content?.[0]?.text as string | undefined;
    const out = json(text);
    return { status: res.status, ...(res.status !== 200 || json(raw)?.result?.isError ? { error: String(out?.error ?? text ?? raw) } : { result: out }) } as { status: number; result?: any; error?: string };
  };
  /** A call from the app's page, as its viewer. */
  const page = async (type: string, config: Record<string, unknown>) => {
    const t = tools.buildAppTools({ apps: strut.apps, registry: strut.getRegistry(), services: strut.services, actor: "ada", admin: false, runStepDeps: { store, workspace: strut.workspace } });
    return t[tools.STEP_RUN_TOOL].execute({ type, config, app: appIdentity(APP, appVersion) }, { toolCallId: "t", messages: [] }) as Promise<{ error?: string; result?: any }>;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const messages = async (channel: string): Promise<any[]> => {
    const r = await page("graph/find", { node_type: "Message", where: { channel }, orderBy: "sent_at", limit: 500 });
    assert.equal(r.error, undefined, r.error);
    return r.result.nodes.map((n: { properties: Record<string, unknown> }) => n.properties);
  };
  /** Each message SAID_BY a Person, as [message_id, the Person's actor], one row per edge. */
  const saidBy = async (): Promise<string[][]> => {
    const d = graph.dialect;
    const rows = await graph.query(`MATCH ${d.node("m", "Message")}-[r:SAID_BY]->${d.node("p", "Person")} RETURN m.message_id AS id, p.actor AS actor`);
    return rows.map((r: Record<string, string>) => [r["id"], r["actor"]]).sort((a: string[], b: string[]) => a[0]!.localeCompare(b[0]!));
  };
  /** The step run over HTTP with the deployment key: a caller that is not a host (a workflow, an import). */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const server = async (config: Record<string, unknown>): Promise<any> => {
    const res = await strut.app.request(`/steps/${encodeURIComponent(LOG)}/run`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-strut-actor": "ada" },
      body: JSON.stringify({ config }),
    });
    return res.json();
  };

  before(async () => {
    process.env["STRUT_API_KEY"] = KEY;
    process.env["STRUT_HOST_KEYS"] = `sphinx:${SPHINX}`;
    root = await mkdtemp(join(tmpdir(), "strut-messages-test-"));
    store = new (await from("store.ts")).MemoryRunStore();
    const { createStrut } = await from("createStrut.ts");
    const { openGraphBackend } = await from("graph/backend.ts");
    const { PRIVATE_NAMESPACE } = await from("graph/ladybug/namespaces.ts");
    const { GraphWorkspaceStore } = await from("graph/workspace-store.ts");
    const { kitForTests } = await from("test-util/app-kit.ts");
    tools = await from("apps/tools.ts");
    appIdentity = (await from("auth.ts")).appIdentity;
    // A LadybugDB file, or a throwaway Neo4j when MESSAGES_TEST_NEO4J_URI names one (empty it first: the suite writes into it).
    const neo4j = process.env["MESSAGES_TEST_NEO4J_URI"];
    graph = neo4j
      ? await openGraphBackend({ kind: "neo4j", uri: neo4j, user: "neo4j", password: process.env["MESSAGES_TEST_NEO4J_PASSWORD"] ?? "", namespace: "default" }, { embeddings: false })
      : await openGraphBackend({ kind: "ladybug", path: join(root, "graph.lbug"), namespace: PRIVATE_NAMESPACE }, { embeddings: false });
    strut = await createStrut({
      workspace: new GraphWorkspaceStore(graph, { materializeDir: join(root, "steps"), appsDir: join(root, "apps") }),
      dataDir: root,
      store,
      kit: await kitForTests(),
      serveUi: false,
      enableChat: false,
      // The door a host calls an app's tools on, as a box has it.
      enableMcp: true,
      autoResume: false,
      orchestrator: false,
      builder: false,
      systemWorkflows: false,
      browserWorkflows: false,
      privacyWorkflows: false,
      mediaWorkflows: false,
      concepts: { personal: false, claims: false },
      stt: false,
      earnings: false,
      staff: false,
      worker: false,
      git: { local: false },
    });
    // Installed by a person, as a box's admin does.
    const res = await strut.app.request("/packages/install", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${KEY}`, "x-strut-actor": "root" },
      body: JSON.stringify({ ref: `file:${HERE}` }),
    });
    const body = await res.json();
    assert.equal(res.status, 201, JSON.stringify(body));
    assert.deepEqual(body.warnings, []);
    appVersion = (await strut.apps.manifestOf(APP)).version;
  });
  after(async () => {
    await strut?.close?.().catch(() => {});
    await graph?.close?.().catch(() => {});
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
    for (const [k, v] of [["STRUT_API_KEY", saved.api], ["STRUT_HOST_KEYS", saved.hosts]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("installs its app, with the daemon's door", async () => {
    assert.match(appVersion, /^v\d+$/);
    assert.deepEqual((await strut.apps.manifestOf(APP)).manifest.hosts, { sphinx: { steps: [LOG], unlinked: true } });
  });

  it("keeps a tribe's batch from the daemon, one Message per message, under sphinx:<tribe>, SAID_BY a sender who linked their account", async () => {
    await strut.people.link({ kind: "sphinx", key: ALICE }, "alice-1", { host: "sphinx" });
    const r = await host(batch);
    assert.equal(r.status, 200, r.error);
    assert.deepEqual(r.result, { channel: `sphinx:${TRIBE}`, kept: 3, already: 0, removed: 0, linked: 1 });
    const kept = await messages(`sphinx:${TRIBE}`);
    assert.deepEqual(
      kept.map((m) => [m.message_id, m.text, m.sent_at, m.sender_name, m.sender ?? null, m.reply_to ?? null, m.kind ?? null, m.channel_name]),
      [
        ["m1", "When do we ship?", "2026-12-15T10:00:00.000Z", "Alice", `sphinx:${ALICE}`, null, null, "Launch crew"],
        ["m2", "Friday, if the review is done.", "2026-12-15T10:01:00.000Z", "Bob", `sphinx:${BOB}`, "m1", null, "Launch crew"],
        ["m3", "(joined)", "2026-12-15T10:02:00.000Z", "Cy", null, null, "join", "Launch crew"],
      ],
    );
    // Bob hasn't linked his account: no Person for him.
    assert.deepEqual(await saidBy(), [["m1", "alice-1"]]);
  });

  it("changes nothing when the daemon sends the same batch again, but links a sender who linked since", async () => {
    await strut.people.link({ kind: "sphinx", key: BOB }, "bob-2", { host: "sphinx" });
    const r = await host(batch);
    assert.equal(r.status, 200, r.error);
    assert.deepEqual(r.result, { channel: `sphinx:${TRIBE}`, kept: 0, already: 3, removed: 0, linked: 2 });
    assert.equal((await messages(`sphinx:${TRIBE}`)).length, 3);
    assert.deepEqual(await saidBy(), [["m1", "alice-1"], ["m2", "bob-2"]], "one edge each, however often it is sent");
  });

  it("removes a message deleted in the tribe", async () => {
    const r = await host({ channel: TRIBE, messages: [{ id: "m2", at: "2026-12-15T10:01:00.000Z", text: "", deleted: true }, { id: "nope", at: "2026-12-15T10:05:00Z", text: "", deleted: true }] });
    assert.equal(r.status, 200, r.error);
    assert.deepEqual(r.result, { channel: `sphinx:${TRIBE}`, kept: 0, already: 0, removed: 1, linked: 0 });
    assert.deepEqual(await saidBy(), [["m1", "alice-1"]], "erased with its edge");
    assert.deepEqual((await messages(`sphinx:${TRIBE}`)).map((m) => m.message_id), ["m1", "m3"]);
  });

  it("refuses a line whose time is not a date, keeping nothing of it", async () => {
    const r = await host({ channel: TRIBE, messages: [{ id: "m8", at: "2026-12-15T10:08:00Z", text: "fine" }, { id: "m9", at: "yesterday", text: "hi" }] });
    // A call it can't take: the daemon drops it rather than sending it again forever.
    assert.equal(r.status, 400, r.error);
    assert.match(r.error ?? "", /not a date/);
    assert.deepEqual((await messages(`sphinx:${TRIBE}`)).map((m) => m.message_id), ["m1", "m3"]);
  });

  it("lets the host call only the log", async () => {
    const r = await host({ node_type: "Message", where: {} }, "graph/find");
    assert.notEqual(r.status, 200);
  });

  it("takes another caller's chat as <service>:<id>, and refuses one that names no service", async () => {
    const bare = await server({ channel: "C024BE91L", messages: [{ id: "1", at: "2026-12-15T11:00:00Z", text: "standup in 5" }] });
    assert.match(JSON.stringify(bare), /names no chat service/);
    const slack = await server({ channel: "slack:C024BE91L", channel_name: "#eng", messages: [{ id: "1", at: "2026-12-15T11:00:00Z", text: "standup in 5", sender_name: "Dee" }] });
    assert.equal(slack.output?.kept ?? slack.kept, 1, JSON.stringify(slack));
    assert.deepEqual((await messages("slack:C024BE91L")).map((m) => [m.text, m.sender_name]), [["standup in 5", "Dee"]]);
  });
});
