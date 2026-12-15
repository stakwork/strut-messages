import { z, defineStep } from "strut";

const WHO = "stadeum/messages/log";
const MESSAGE = "Message";
/** At most this many messages in one call. */
const BATCH_MAX = 500;
/** strut's TEXT_MAX_CHARS: the longest text a node keeps whole. */
const TEXT_MAX = 50_000;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(ctx: any, type: string, cfg: Record<string, unknown>): Promise<any> {
  const def = ctx?.registry?.[type];
  if (!def) throw new Error(`${WHO}: step ${type} not in registry`);
  const out = await def.run(def.input.parse(cfg), ctx);
  if (typeof out === "string") throw new Error(`${WHO}: ${type}: ${out}`);
  return out;
}

const id = (what: string) => z.string().trim().min(1).max(200).describe(what);

const message = z.object({
  id: id("The chat's id for the message, unique in its channel."),
  at: z
    .string()
    .trim()
    .min(1)
    .max(64)
    // Checked with the input, so a batch with one bad line is refused whole (a 400 to a host), never half kept.
    .refine((s) => !Number.isNaN(Date.parse(s)), { message: "not a date: write it ISO 8601" })
    .describe("When it was written, ISO 8601."),
  text: z.string().max(TEXT_MAX).describe("What it says. Empty on a deleted one."),
  sender_name: z.string().trim().max(200).optional().describe("The name it was shown under."),
  sender: z.string().trim().max(200).optional().describe("The sender's account on the chat (a Sphinx key), only when known."),
  reply_to: id("The id of the message it answers or quotes.").optional(),
  thread: id("The id of the first message of the thread it is in.").optional(),
  kind: z.string().trim().max(32).optional().describe("Not words: call, join, leave, boost, file. Unset: a text message."),
  sats: z.number().int().nonnegative().optional().describe("A boost's sats."),
  deleted: z.boolean().optional().describe("It was deleted: what was kept under its id is removed."),
});

/** `<host>:<id>`: a host's call names its own chats, so its name goes first; any other caller names the medium itself. */
function qualified(host: string | undefined, raw: string, what: string): string {
  if (host) return raw.startsWith(`${host}:`) ? raw : `${host}:${raw}`;
  if (!/^[a-z][a-z0-9-]*:./.test(raw)) throw new Error(`${WHO}: ${what} "${raw}" names no chat service: write it as <service>:<id>, e.g. slack:C024BE91L`);
  return raw;
}

/**
 * A batch of what was said in one chat, kept as Message nodes (one per message, keyed by channel and id, so the
 * same batch twice changes nothing). The program in the chat calls it: a HOST (the Sphinx daemon) on strut's
 * `POST /mcp`, as the app's `hosts:` lets it, its name prefixed to the channel and the sender. A deleted message is
 * removed for good. A message whose sender linked their account is SAID_BY their Person (`people/person`); one
 * sent before they linked it is linked when it comes again.
 */
export default defineStep({
  type: WHO,
  effect: "write",
  description:
    "Keep what was said in one chat as Message nodes: { channel, channel_name?, messages: [{ id, at, text, sender_name?, sender?, reply_to?, thread?, kind?, sats?, deleted? }] }, " +
    `oldest first, at most ${BATCH_MAX}. One node per message, keyed by channel and id: sending one again changes nothing; deleted: true removes it. ` +
    "A host's call has its name put before channel and sender (sphinx:<tribe key>); any other caller writes channel as <service>:<id>. " +
    "A message whose sender's account someone linked is SAID_BY that Person. " +
    "Output: { channel, kept (new), already (kept before), removed, linked (SAID_BY a Person) }.",
  input: z.object({
    channel: id("The chat's id: a Sphinx tribe's key, a Slack channel's id."),
    channel_name: z.string().trim().max(200).optional().describe("The chat's name, as people see it."),
    messages: z.array(message).max(BATCH_MAX),
  }),
  output: z.object({ channel: z.string(), kept: z.number(), already: z.number(), removed: z.number(), linked: z.number() }),
  async run(cfg, ctx) {
    const host = (ctx as { host?: { name?: string } } | undefined)?.host?.name;
    const channel = qualified(host, cfg.channel, "channel");
    const out = { channel, kept: 0, already: 0, removed: 0, linked: 0 };
    // Each sender's Person, asked once a batch: null when nobody linked the account.
    const people = new Map<string, Promise<string | null>>();
    const personOf = (account: string) => {
      if (!people.has(account)) people.set(account, linkedPerson(ctx, account));
      return people.get(account)!;
    };
    for (const m of cfg.messages) {
      if (m.deleted) {
        const found = await call(ctx, "graph/find", { node_type: MESSAGE, where: { channel, message_id: m.id }, limit: 1 });
        const ref = found?.nodes?.[0]?.ref_id;
        if (ref) {
          await call(ctx, "graph/delete-node", { ref_id: ref, reason: "deleted in the chat" });
          out.removed++;
        }
        continue;
      }
      const data: Record<string, unknown> = { channel, message_id: m.id, text: m.text, sent_at: new Date(Date.parse(m.at)).toISOString() };
      if (cfg.channel_name) data["channel_name"] = cfg.channel_name;
      if (m.sender_name) data["sender_name"] = m.sender_name;
      if (m.sender) data["sender"] = host ? qualified(host, m.sender, "sender") : m.sender;
      if (m.reply_to) data["reply_to"] = m.reply_to;
      if (m.thread) data["thread"] = m.thread;
      if (m.kind) data["kind"] = m.kind;
      if (m.sats !== undefined) data["sats"] = m.sats;
      const r = await call(ctx, "graph/create-node", { node_type: MESSAGE, node_data: data });
      if (r?.status === "Warning") out.already++;
      else out.kept++;
      const person = typeof data["sender"] === "string" && r?.ref_id ? await personOf(data["sender"]) : null;
      if (person) {
        // One edge per pair: linking it again is the same edge.
        await call(ctx, "graph/create-triplet", { source_ref_id: r.ref_id, edge_type: SAID_BY, target_ref_id: person });
        out.linked++;
      }
    }
    return out;
  },
});

const SAID_BY = "SAID_BY";

/** The Person of whoever linked `account`, or null. A strut whose `people/person` takes no account yet (before
 *  stakwork/strut's linked accounts reached steps) refuses the input: then nobody is linked, and the messages are
 *  kept all the same. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function linkedPerson(ctx: any, account: string): Promise<string | null> {
  try {
    return (await call(ctx, "people/person", { account }))?.ref_id ?? null;
  } catch (e) {
    if ((e as Error)?.name === "ZodError") return null;
    throw e;
  }
}
