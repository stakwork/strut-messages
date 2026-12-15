# stadeum/messages

What people say in chats, kept in strut's graph: one `Message` node per
message, so a conversation can be read back and searched. Sphinx tribes
first; any chat a program brings to strut (Slack, email) works the same way.

- **`Message`** (`graph/Message.yaml`): `text`, `sent_at`, `sender_name`,
  `sender` (the sender's account on the chat, only when the chat says who it
  was), `channel` (where: `<service>:<the chat's id>`, e.g.
  `sphinx:<tribe key>`), `channel_name`, `reply_to` and `thread` (other
  messages' `message_id` in the same channel), `kind` (a call, a join, a
  boost, a file: not words). Keyed by `channel` and `message_id`, so the same
  message sent twice is one node. A message deleted in the chat is removed
  for good. `Message -SAID_BY-> Person` when whoever holds the sender's
  account linked it to themselves on this strut (strut's `people/person`
  with `account`); a stranger's message has no Person.
- **`stadeum/messages/log`** (`steps/log.ts`): takes one chat's batch,
  `{ channel, channel_name?, messages: [{ id, at, text, sender_name?, sender?,
  reply_to?, thread?, kind?, sats?, deleted? }] }`, oldest first, and answers
  `{ channel, kept, already, removed, linked }`. A batch with a bad line is
  refused whole. A message sent before its sender linked their account is
  linked when it is sent again.
- **The app** (`apps/messages`, `stadeum/messages/messages`): the chats and
  what was said in them. Its `hosts:` lets the Sphinx daemon call the log.
- **The `Messages` page** (`concepts/Messages.md`): how an agent reads them.

## How messages arrive

The program that is in the chat is a strut HOST (a key in
`STRUT_HOST_KEYS`). It calls the log on strut's `POST /mcp`, as it calls any
app's tool (strut `docs/apps.md`, "A host calls an app's tools"):

```json
{ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
  "params": { "name": "step_run", "arguments": {
    "app": "stadeum/messages/messages",
    "type": "stadeum/messages/log",
    "config": { "channel": "<tribe key>", "channel_name": "Launch crew",
                "messages": [{ "id": "…", "at": "2026-12-15T10:00:00Z", "text": "When do we ship?", "sender_name": "Alice" }] } } } }
```

with `Authorization: Bearer <host key>` and `x-strut-account: <host>:<its own
account>`. The host's name goes before `channel` and `sender`
(`sphinx:<tribe key>`). 200 is kept; 400 is a batch it can't take (drop
it); 5xx is send it again.

The Sphinx daemon (stakwork/sphinx `wasm/daemon`) does this with
`DAEMON_REPLY=strut` and `DAEMON_LOG=on`. Another chat needs a host key of
its own and a line under `hosts:` in `apps/messages/app.yaml`.

Linking a sender to their `Person` needs a strut whose `people/person`
takes an `account`. On an older strut the messages are kept all the same,
with no Person.

## Test

Against a checkout of stakwork/strut with its install:

```bash
STRUT_DIR=../strut npm test
```

On Neo4j, as a box runs it, against an empty throwaway server:

```bash
MESSAGES_TEST_NEO4J_URI=bolt://localhost:7690 MESSAGES_TEST_NEO4J_PASSWORD=… STRUT_DIR=../strut npm test
```
