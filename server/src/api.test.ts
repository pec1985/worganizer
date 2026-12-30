import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "kysely";
import { api } from "./api";
import { connect } from "./db";
import { migrate } from "./migrate";
import { sendReminders } from "./reminders";
import type { List, Week } from "./schema";
import { HttpError } from "./errors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const pool = connect();
const schema = "test_" + crypto.randomUUID().replaceAll("-", "");
const db = connect(schema);
let handler: ReturnType<typeof api>;

beforeAll(async () => {
  await pool.schema.createSchema(schema).execute();
  await migrate(db);
  handler = api(db, async uid => {
    if (!uid) throw new HttpError(401, "Missing credentials");
    return { uid, email: uid + "@example.com" };
  });
});

afterAll(async () => {
  await handler?.close();
  await db.destroy();
  await pool.schema.dropSchema(schema).ifExists().cascade().execute();
  await pool.destroy();
});

async function call(uid: string, path: string, body?: unknown, expected = 200) {
  const response = await handler.inject({
    url: "/v1/" + path,
    method: body === undefined ? "GET" : "PUT",
    headers: { authorization: uid, "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
  if (response.statusCode !== expected) console.error(response.body);
  expect(response.statusCode).toBe(expected);
  return response.statusCode === 204 ? null : response.json();
}

async function sync(uid: string): Promise<{ week: Week; lists: (List & { id: string })[] }> {
  return call(uid, "sync");
}

function item(title: string, assignedTo: string | null = null) {
  return { id: crypto.randomUUID(), title, assignedTo, completed: false, position: 0 };
}

test("assignment colors are shared and only the signed-in member can change their own", async () => {
  await call("alice", "assignment-color", { color: "purple" }, 204);
  await call("bob", "assignment-color", { color: "green" }, 204);
  await call("bob", "assignment-color", { color: "red", uid: "alice" }, 400);
  await call("alice", "assignment-color", { color: "invalid" }, 400);
  const { users } = await call("bob", "sync");
  expect(users).toEqual([
    { uid: "alice", email: "alice@example.com", assignmentColor: "purple" },
    { uid: "bob", email: "bob@example.com", assignmentColor: "green" },
  ]);
});

test("first sign-ins share one Shopping list with automatic family membership", async () => {
  const [alice, bob] = await Promise.all([sync("alice"), sync("bob")]);
  const shopping = alice.lists[0]!;
  expect(shopping.name).toBe("Shopping");
  expect(shopping.access).toBe("Shared");
  expect(bob.lists[0]!.id).toBe(shopping.id);
  const path = "lists/" + shopping.id;
  const edit = { name: shopping.name, access: shopping.access, revision: shopping.revision,
    memberUids: shopping.memberUids, items: [item("Milk", "bob")] };
  await call("alice", path, edit);
  const current = (await sync("bob")).lists[0]!;
  expect(current.items[0]?.assignedTo).toBe("bob");
  await call("bob", path, { ...edit, revision: current.revision, items: [item("Bread", "alice")] });
  const later = (await sync("carol")).lists[0]!;
  expect(later.id).toBe(shopping.id);
  expect(later.items[0]?.title).toBe("Bread");
  await call("alice", path, { ...edit, revision: later.revision, access: "Private" }, 403);
  await call("bob", path, { ...edit, revision: later.revision, items: [item("Fruit", "unknown")] }, 422);
  const owner = await db.selectFrom("lists").select("owner_id").where("id", "=", shopping.id).executeTakeFirstOrThrow();
  const deletion = await handler.inject({
    method: "DELETE", url: "/v1/" + path,
    headers: { authorization: owner.owner_id, "if-match": `"${later.revision}"` },
  });
  expect(deletion.statusCode).toBe(403);
});

test("private lists stay isolated and shared assignments require membership", async () => {
  await sync("alice");
  await sync("bob");
  const path = "lists/" + crypto.randomUUID();
  const input: List = {
    revision: 0, name: "Chores", access: "Private", memberUids: [], items: [item("Dishes", "bob")],
  };
  await call("alice", path, input, 422);
  input.access = "Shared";
  await call("alice", path, input, 422);
  input.memberUids = ["bob"];
  await call("alice", path, input, 201);
  const shared = (await sync("bob")).lists.find(l => l.name === "Chores");
  expect(shared?.items[0]?.assignedTo).toBe("bob");
  await call("bob", path, { ...input, revision: 1, name: "New name" }, 403);
  await call("bob", path, { ...input, revision: 1, items: [] });
  await call("alice", path, { ...input, revision: 1 }, 409);
  await call("alice", path, { ...input, revision: 2, access: "Private", items: [], memberUids: [] });
  expect((await sync("bob")).lists).toHaveLength(1);
  await call("bob", path, { ...input, revision: 3 }, 404);
});

test("Sunday rollover, Monday archive, and stale snapshots across a daylight-saving change", async () => {
  const { week } = await sync("alice");
  const done = { ...item("Done", "bob"), day: "Monday", completed: true };
  const open = { ...item("Open"), day: "Sunday" };
  const backlog = { ...item("Old"), day: "Backlog", completed: true };
  const input = { revision: week.revision, items: [done, open, backlog] };
  await call("alice", "week", input);
  const cutoff = await sql<{ at: Date }>`SELECT next_sunday('2026-03-28 12:00Z', 'Europe/Madrid', '18:00') AS at`.execute(db);
  expect(cutoff.rows[0]!.at.toISOString()).toBe("2026-03-29T16:00:00.000Z");
  // Use a future boundary so sync requests use the real clock without triggering catch-up.
  await db.updateTable("family_week").set({ next_rollover: new Date("2030-03-31T16:00:00Z") }).execute();
  await sql`SELECT advance_week('2030-03-31 15:59:59Z')`.execute(db);
  expect((await sync("bob")).week.items.find(i => i.id === open.id)?.day).toBe("Sunday");
  await sql`SELECT advance_week('2030-03-31 16:00Z')`.execute(db);
  const sunday = (await sync("bob")).week;
  expect(sunday.items.map((i: { title: string; day: string }) => [i.title, i.day])).toEqual([
    ["Done", "Monday"], ["Old", "Backlog"], ["Open", "Backlog"],
  ]);
  await call("alice", "week", { revision: sunday.revision - 1, items: [] }, 409);
  const fresh = { ...item("Next week"), day: "Monday", completed: true };
  await call("bob", "week", { revision: sunday.revision, items: [...sunday.items, fresh] });
  await sql`SELECT advance_week('2030-04-01 05:59:59Z')`.execute(db);
  expect((await sync("alice")).week.items).toHaveLength(4);
  await sql`SELECT advance_week('2030-04-01 06:00Z')`.execute(db);
  const monday = (await sync("alice")).week;
  expect(monday.items).toHaveLength(3);
  await call("alice", "week", { revision: monday.revision, items: [] });
  const history = await db.selectFrom("week_items").select(["id", "archived_at"]).execute();
  expect(history).toHaveLength(1);
  expect(history[0]!.id).toBe(done.id);
  expect(history[0]!.archived_at?.toISOString()).toBe("2030-04-01T06:00:00.000Z");
});

test("reminders target the assignee once and skip completed items", async () => {
  const aliceDevice = "a".repeat(22);
  const bobDevice = "b".repeat(22);
  await call("alice", "devices/" + aliceDevice, {}, 204);
  await call("bob", "devices/" + bobDevice, {}, 204);
  const { week } = await sync("alice");
  const reminder = { ...item("Collect parcel", "bob"), day: "Friday", remindAt: new Date().toISOString() };
  const done = { ...reminder, id: crypto.randomUUID(), completed: true };
  await call("alice", "week", { revision: week.revision, items: [reminder, done] });
  const sent: string[] = [];
  for (let i = 0; i < 2; i++) {
    await sendReminders(db, async message => sent.push(message.fid));
  }
  expect(sent).toEqual([bobDevice]);
});

test("schedule changes validate the time zone and use the same revision as the week", async () => {
  const { week } = await sync("alice");
  const input = { revision: week.revision, timeZone: "Europe/Madrid", sundayAt: "19:30", mondayAt: "07:00" };
  await call("alice", "week/schedule", { ...input, timeZone: "Unknown/Zone" }, 422);
  const updated = await call("alice", "week/schedule", input);
  expect(updated.sundayAt).toBe("19:30");
  expect(updated.mondayAt).toBe("07:00");
  await call("bob", "week", { revision: week.revision, items: [] }, 409);
  await call("alice", "week", { revision: updated.revision, items: [
    { ...item("Unknown", "nobody"), day: "Sunday" },
  ] }, 422);
});

test("competing writes cannot both replace a week snapshot", async () => {
  const { week } = await sync("alice");
  const write = (uid: string) => handler.inject({
    method: "PUT", url: "/v1/week", headers: { authorization: uid },
    payload: { revision: week.revision, items: [{ ...item(uid), day: "Friday" }] },
  });
  const results = await Promise.all([write("alice"), write("bob")]);
  expect(results.map(r => r.statusCode).sort()).toEqual([200, 409]);
  expect((await sync("alice")).week.items).toHaveLength(1);
});

test("MCP tools preserve other items, family permissions and list revisions over stdio", async () => {
  const service = api(db, async authorization => {
    const uid = authorization?.match(/^Bearer (alpha|bravo)$/)?.[1];
    if (!uid) throw new HttpError(401, "Missing credentials");
    return { uid, email: uid + "@example.test" };
  });
  const clients: Client[] = [];
  try {
    const url = await service.listen({ host: "127.0.0.1", port: 0 });
    async function connectAccount(uid: string) {
      const client = new Client({ name: "test", version: "1" });
      clients.push(client);
      await client.connect(new StdioClientTransport({
        command: process.execPath,
        args: ["--no-env-file", import.meta.dir + "/mcp.ts"],
        env: { WORGANIZER_API_URL: url, WORGANIZER_ID_TOKEN: uid },
      }));
      return async (name: string, args: Record<string, unknown> = {}, error = false) => {
        const result = await client.callTool({ name, arguments: args });
        expect(Boolean(result.isError)).toBe(error);
        const text = (result.content as { text: string }[])[0]!.text;
        return error ? text : JSON.parse(text);
      };
    }
    const alpha = await connectAccount("alpha");
    const bravo = await connectAccount("bravo");
    await alpha("set_assignment_color", { color: "teal" });
    const data = await bravo("get_organizer");
    expect(data.users).toContainEqual(expect.objectContaining({ uid: "alpha", assignmentColor: "teal" }));
    const shopping = data.lists[0];
    await bravo("delete_list", { listId: shopping.id, revision: shopping.revision }, true);
    await alpha("add_items", { listId: shopping.id, items: [{ title: "Milk", day: "Friday" }] }, true);
    const { id: listId, revision } = await alpha("create_list", { name: "Packing" });
    await bravo("add_items", { listId, items: [{ title: "Shoes" }] }, true);
    await alpha("update_list", { listId, access: "Shared", memberUids: ["bravo"] });
    const { items: [first, second] } = await bravo("add_items", {
      listId, items: [{ title: "Shoes", assignedTo: "bravo" }, { title: "Socks" }],
    });
    await bravo("update_list", { listId, name: "Travel" }, true);
    await bravo("update_item", { listId, itemId: second.id, beforeId: first.id, completed: true });
    await alpha("delete_list", { listId, revision }, true);
    const updated = await alpha("update_list", { listId, name: "Travel" });
    const shared = (await bravo("get_organizer")).lists.find((l: { id: string }) => l.id === listId);
    expect(shared.items).toMatchObject([{ title: "Socks", completed: true }, { title: "Shoes", assignedTo: "bravo" }]);
    await alpha("delete_list", { listId, revision: updated.revision });

    const { items: [task] } = await alpha("add_items", {
      items: [{ title: "Call", assignedTo: "bravo", remindAt: "2099-01-01T10:00:00+01:00" }],
    });
    expect(task.day).toBe("Backlog");
    await bravo("update_item", { itemId: task.id, day: "Friday", remindAt: null, assignedTo: null });
    const { week } = await alpha("get_organizer");
    expect(week.items).toContainEqual(expect.objectContaining({
      id: task.id, day: "Friday", createdBy: "alpha", assignedTo: null, remindAt: null,
    }));
    await alpha("delete_item", { itemId: task.id });
    const schedule = await bravo("set_week_schedule", { sundayAt: "17:00" });
    expect((await alpha("get_organizer")).week).toMatchObject({
      sundayAt: "17:00", mondayAt: week.mondayAt, revision: schedule.revision,
    });
  } finally {
    await Promise.all(clients.map(client => client.close()));
    await service.close();
  }
});
