---
name: Messages
description: "What people said in the chats this server is in (Sphinx tribes, and others): one Message node per message, to read a conversation back or find who said what."
---
# Messages

Every message said in a chat this server is in is a `Message` node: `text` (what was said), `sent_at` (when), `sender_name` (who, as the chat showed them) and `channel` (where). `channel` is `<service>:<the chat's id>`, for example `sphinx:<tribe key>`. `channel_name` is the chat's name as people see it.

- To read a conversation, use `graph/find` with `node_type: Message`, `where: { channel }`, ordered by `sent_at`. To find who said something, search the text with `graph/graph-search`.
- `reply_to` and `thread` hold another message's `message_id` in the same channel.
- `kind` is set when a line isn't someone's words: a call, someone joining or leaving, a boost, a file.
- `sender` is the sender's account on the chat, and only present when the chat said who it was. Without it, `sender_name` is just the name they chose.
- A message is `SAID_BY` a `Person` when the sender linked that account to themselves here. To see what someone said, follow `SAID_BY` back from their Person.
- A message deleted in the chat is gone from the graph too.

The program in the chat hands messages over a batch at a time (`stadeum/messages/log`), so the newest can be a minute behind.
