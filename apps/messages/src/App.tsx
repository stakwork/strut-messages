import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useGraphChanges, useStrutClient } from "@strut/kit";
import { cn } from "@/lib/utils";

/** A Message node as graph/find returns it. */
interface Found {
  ref_id: string;
  properties: {
    channel: string;
    channel_name?: string;
    message_id: string;
    text: string;
    sent_at: string;
    sender_name?: string;
    kind?: string;
  };
}

/** How many messages a read takes: the chats list from the newest, one chat's from its newest. */
const PAGE = 500;

function useMessages(where: Record<string, unknown> | null, rev: number) {
  const client = useStrutClient();
  return useQuery({
    queryKey: ["messages", where, rev],
    enabled: where !== null,
    queryFn: async () => {
      const r = await client.run<{ nodes: Found[] }>("graph/find", { node_type: "Message", where: where ?? {}, orderBy: "sent_at", desc: true, limit: PAGE });
      return r.nodes;
    },
  });
}

const time = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

export default function App() {
  const { rev } = useGraphChanges(["Message"]);
  const recent = useMessages({}, rev);
  const chats = useMemo(() => {
    const seen = new Map<string, { channel: string; name: string; last: string }>();
    for (const n of recent.data ?? []) {
      const p = n.properties;
      if (!seen.has(p.channel)) seen.set(p.channel, { channel: p.channel, name: p.channel_name || p.channel, last: p.sent_at });
    }
    return [...seen.values()];
  }, [recent.data]);
  const [picked, setPicked] = useState<string | null>(null);
  const channel = picked ?? chats[0]?.channel ?? null;
  const shown = useMessages(channel ? { channel } : null, rev);
  const lines = useMemo(() => [...(shown.data ?? [])].reverse(), [shown.data]);

  if (recent.isLoading) return <p className="p-6 text-sm text-muted-foreground">Loading…</p>;
  if (recent.error) return <p className="p-6 text-sm text-destructive">{String(recent.error)}</p>;
  if (!chats.length) return <p className="p-6 text-sm text-muted-foreground">No messages yet.</p>;

  return (
    <div className="flex h-screen">
      <nav className="w-64 shrink-0 overflow-y-auto border-r p-2" data-testid="chats">
        {chats.map((c) => (
          <button
            key={c.channel}
            onClick={() => setPicked(c.channel)}
            className={cn("block w-full truncate rounded-md px-3 py-2 text-left text-sm hover:bg-muted", c.channel === channel && "bg-muted font-medium")}
          >
            {c.name}
            <span className="block text-xs text-muted-foreground">{time(c.last)}</span>
          </button>
        ))}
      </nav>
      <main className="flex-1 overflow-y-auto p-6" data-testid="messages">
        {lines.map((n) => (
          <div key={n.ref_id} className="mb-3">
            <div className="text-xs text-muted-foreground">
              <span className="font-medium text-foreground">{n.properties.sender_name || "Someone"}</span> · {time(n.properties.sent_at)}
            </div>
            <p className={cn("whitespace-pre-wrap text-sm", n.properties.kind && "italic text-muted-foreground")}>{n.properties.text}</p>
          </div>
        ))}
      </main>
    </div>
  );
}
