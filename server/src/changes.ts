import type { WebSocket } from "ws";
import type { Db } from "./db";

export type NotifyChange = (privateOwner?: string) => void;

export function readMembers(db: Db) {
  return db.selectFrom("users")
    .select(["uid", "email", "assignment_color as assignmentColor"]).orderBy("email").execute();
}

export async function readRevisions(db: Db, uid: string) {
  const { revision } = await db.selectFrom("family_week").select("revision").executeTakeFirstOrThrow();
  const lists = await db.selectFrom("lists").select(["id", "revision"])
    .where(eb => eb.or([eb("access", "=", "Shared"), eb("owner_id", "=", uid)]))
    .execute();
  return { week: revision, lists };
}

export class ChangeStream {
  private readonly connections = new Map<WebSocket, string>();

  readonly notify: NotifyChange = privateOwner => {
    for (const [socket, uid] of this.connections) {
      if (privateOwner && uid !== privateOwner) continue;
      if (socket.readyState !== socket.OPEN) continue;
      try {
        socket.send('{"type":"organizer-changed"}', error => {
          if (error) socket.terminate();
        });
      } catch {
        socket.terminate();
      }
    }
  };

  async subscribe(socket: WebSocket, db: Db, uid: string) {
    // Subscribe before reading versions so edits during the handshake also reach this client.
    this.connections.set(socket, uid);
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate();
      alive = false;
      socket.ping();
    }, 30_000);
    socket.on("pong", () => { alive = true; });
    socket.once("close", () => {
      clearInterval(heartbeat);
      this.connections.delete(socket);
    });
    socket.on("error", () => socket.terminate());
    socket.on("message", () => socket.close(1008, "Read-only connection"));
    try {
      const [revisions, users] = await Promise.all([readRevisions(db, uid), readMembers(db)]);
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify({ type: "ready", ...revisions, users }));
      }
    } catch {
      socket.close(1011, "Could not load organizer versions");
    }
  }
}
