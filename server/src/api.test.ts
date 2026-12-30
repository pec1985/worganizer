import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { sql } from "kysely";
import { api, sync as readOrganizer } from "./api";
import { connect } from "./db";
import { migrate } from "./migrate";
import { sendReminders } from "./reminders";
import { writeWeek } from "./week";
import { ChangeStream } from "./changes";
import { once } from "node:events";
import type { List, Week } from "./schema";
import { HttpError } from "./errors";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { auth, type OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { OAuthClientInformationMixed, OAuthTokens } from "@modelcontextprotocol/sdk/shared/auth.js";
import { oauthConfig, registerMcp } from "./mcp-oauth";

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

test("all family accounts can access existing shared lists and lists created before they signed in", async () => {
  await sync("alice");
  const existing = crypto.randomUUID();
  await db.insertInto("lists").values({ id: existing, owner_id: "alice", name: "Packing", access: "Shared" }).execute();
  const id = crypto.randomUUID();
  const input = { revision: 0, name: "Errands", access: "Shared", items: [item("Keys")] };
  await call("alice", "lists/" + id, input, 201);
  const { lists } = await sync("dana");
  expect(lists.find(list => list.id === existing)?.memberUids).toContain("dana");
  expect(lists.find(list => list.id === id)?.items).toEqual(input.items);
  await call("dana", "lists/" + id, { ...input, revision: 1, items: [item("Keys", "alice")] });
  expect((await sync("alice")).lists.find(list => list.id === id)?.items[0]?.assignedTo).toBe("alice");
});

test("private lists stay isolated and shared assignments require a known family member", async () => {
  await sync("alice");
  await sync("bob");
  const path = "lists/" + crypto.randomUUID();
  const input: List = {
    revision: 0, name: "Chores", access: "Private", memberUids: [], items: [item("Dishes", "bob")],
  };
  await call("alice", path, input, 422);
  input.access = "Shared";
  await call("alice", path, { ...input, items: [item("Dishes", "unknown")] }, 422);
  await call("alice", path, input, 201);
  const shared = (await sync("bob")).lists.find(l => l.name === "Chores");
  expect(shared?.items[0]?.assignedTo).toBe("bob");
  await call("bob", path, { ...input, revision: 1, name: "New name" }, 403);
  await call("bob", path, { ...input, revision: 1, items: [] });
  await call("alice", path, { ...input, revision: 1 }, 409);
  await call("alice", path, { ...input, revision: 2, access: "Private", items: [], memberUids: [] });
  expect((await sync("bob")).lists.some(list => list.name === input.name)).toBe(false);
  await call("bob", path, { ...input, revision: 3 }, 404);
});

test("sync returns a consistent week when a save commits during the snapshot", async () => {
  const { week } = await sync("alice");
  const before = await writeWeek(db, "alice", {
    revision: week.revision,
    items: [{ ...item("Before"), day: "Monday", remindAt: "2099-01-01T10:00:00+01:00" }],
  });
  let saved = false;
  const reader = db.withPlugin({
    transformQuery: ({ node }) => node,
    async transformResult({ result }) {
      // Commit the save after the settings query returns, before sync can issue another query.
      if (result.rows[0]?.nextRollover) {
        await writeWeek(db, "alice", {
          revision: before.revision, items: [{ ...item("After"), day: "Tuesday", remindAt: null }],
        });
        saved = true;
      }
      return result;
    },
  });
  const snapshot = await readOrganizer(reader, "alice");
  expect(saved).toBe(true);
  expect(snapshot.week).toEqual(before);
  expect(snapshot.week.items[0]?.remindAt).toEqual(new Date("2099-01-01T09:00:00Z"));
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
  const silentDevice = "c".repeat(22);
  await call("bob", "devices/" + silentDevice, {}, 204);
  await call("bob", "devices/" + silentDevice, { reminders: false }, 204);
  const { week } = await sync("alice");
  // Registration and reminder eligibility use the database clock.
  const { now } = (await sql<{ now: Date }>`SELECT now()`.execute(db)).rows[0]!;
  const reminder = { ...item("Collect parcel", "bob"), day: "Friday", remindAt: now.toISOString() };
  const done = { ...reminder, id: crypto.randomUUID(), completed: true };
  await call("alice", "week", { revision: week.revision, items: [reminder, done] });
  const sent: string[] = [];
  for (let i = 0; i < 2; i++) {
    await sendReminders(db, async message => sent.push(message.fid));
  }
  expect(sent).toEqual([bobDevice]);
  await db.deleteFrom("devices").execute();
});

function openSocket(service: ReturnType<typeof api>, authorization?: string) {
  const url = service.listeningOrigin.replace("http:", "ws:") + "/v1/changes";
  return new WebSocket(url, { headers: authorization ? { authorization } : {} });
}

async function subscribe(service: ReturnType<typeof api>, authorization: string) {
  const socket = openSocket(service, authorization);
  const [message] = await once(socket, "message");
  const ready = JSON.parse(String(message.data));
  expect(ready.type).toBe("ready");
  return { socket, ready };
}

test("WebSockets authorize family members and deliver committed changes by visibility", async () => {
  await handler.listen({ host: "127.0.0.1", port: 0 });
  await once(openSocket(handler), "error");
  const alice = await subscribe(handler, "alice");
  const bob = await subscribe(handler, "bob");
  const second = await subscribe(handler, "bob");
  const id = crypto.randomUUID();
  const edit = { name: "Errands", access: "Shared", items: [item("Milk")] };
  const clients = [alice, bob, second];
  const received = clients.map(() => [] as string[]);
  clients.forEach(({ socket }, index) => {
    socket.addEventListener("message", event => received[index]!.push(JSON.parse(event.data).type));
  });
  try {
    expect(alice.ready).toEqual({ type: "ready", ...await call("alice", "revisions"),
      users: (await call("alice", "sync")).users });
    const path = "lists/" + id;
    await call("bob", path, { ...edit, revision: 0 }, 201);
    // An edit between the initial REST snapshot and the upgrade must be visible in ready.
    const late = await subscribe(handler, "alice");
    expect(late.ready.lists).toContainEqual({ id, revision: 1 });
    late.socket.close();
    await call("bob", path, { ...edit, revision: 0 }, 409);
    await call("bob", path, { ...edit, revision: 1, access: "Private" });
    await call("bob", path, { ...edit, revision: 2, access: "Private" });
    const { socket, ready } = await subscribe(handler, "alice");
    expect(ready.lists).not.toContainEqual({ id, revision: 3 });
    socket.close();
    const deleted = await handler.inject({
      method: "DELETE", url: "/v1/" + path, headers: { authorization: "bob", "if-match": '"3"' },
    });
    expect(deleted.statusCode).toBe(204);
    const { week } = await sync("bob");
    await call("bob", "week", { revision: week.revision, items: [] });
    await call("alice", "week/schedule", {
      revision: week.revision + 1, timeZone: "Europe/Madrid", sundayAt: "18:00", mondayAt: "08:00",
    });
    await db.updateTable("family_week").set({ next_rollover: new Date(0) }).execute();
    await sync("alice");
    await call("bob", "assignment-color", { color: "green" }, 204);
    const changed = "organizer-changed";
    for (const [index, count] of [6, 8, 8].entries()) {
      while (received[index]!.length < count) await once(clients[index]!.socket, "message");
      expect(received[index]).toEqual(Array(count).fill(changed));
    }
  } finally {
    for (const { socket } of clients) socket.close();
  }
});

test("connected phones refresh the roster only after committed REST and MCP changes", async () => {
  const changes = new ChangeStream();
  const notify = spyOn(changes, "notify");
  const origin = "https://organizer.example.test";
  const redirect = "https://claude.ai/api/mcp/auth_callback";
  let email = "delta@example.test";
  let clientId: string;
  const verify = async (authorization?: string) => {
    if (!authorization) throw new HttpError(401, "Missing credentials");
    if (authorization === "observer") return { uid: "observer", email: "observer@example.test" };
    if (authorization === "Bearer expired") {
      // Simulate the pending grant expiring while Firebase verifies the token.
      await db.deleteFrom("mcp_grants").where("client_id", "=", clientId).where("uid", "is", null).execute();
    }
    return { uid: authorization === "rest" ? "delta" : "echo", email };
  };
  const service = api(db, verify, changes);
  const config = oauthConfig({ origin, FIREBASE_PROJECT_ID: "demo", WORGANIZER_FIREBASE_API_KEY: "test" })!;
  registerMcp(service, db, verify, config, changes.notify);
  const snapshot = (authorization: string) => service.inject({ url: "/v1/sync", headers: { authorization } });
  const approve = async (idToken = "mcp") => {
    const page = await service.inject({ url: "/authorize", query: {
      client_id: clientId, redirect_uri: redirect, response_type: "code",
      code_challenge_method: "S256", code_challenge: "a".repeat(43),
    } });
    const requestId = page.body.match(/"requestId":"([^"]+)"/)![1];
    return service.inject({ method: "POST", url: "/authorize", headers: { origin }, payload: { requestId, idToken } });
  };
  await service.listen({ host: "127.0.0.1", port: 0 });
  await snapshot("observer");
  const { socket } = await subscribe(service, "observer");
  notify.mockClear();
  try {
    const registration = await service.inject({ method: "POST", url: "/register", payload: {
      redirect_uris: [redirect], token_endpoint_auth_method: "none",
    } });
    clientId = registration.json().client_id;
    for (const [uid, write] of [["delta", () => snapshot("rest")], ["echo", () => approve()]] as const) {
      for (email of [uid + "@example.test", uid + "-new@example.test"]) {
        const event = once(socket, "message");
        expect((await write()).statusCode).toBe(200);
        expect(JSON.parse((await event)[0].data)).toEqual({ type: "organizer-changed" });
        expect((await snapshot("observer")).json().users).toContainEqual({ uid, email, assignmentColor: null });
        expect((await write()).statusCode).toBe(200);
        expect(notify).toHaveBeenCalledTimes(1);
        notify.mockClear();
      }
    }
    email = "rejected@example.test";
    await db.schema.alterTable("users").addCheckConstraint("reject_email", sql`email <> 'rejected@example.test'`).execute();
    expect((await snapshot("rest")).statusCode).toBe(500);
    await db.schema.alterTable("users").dropConstraint("reject_email").execute();
    expect((await approve("expired")).statusCode).toBe(400);
    expect(notify).not.toHaveBeenCalled();
    const { users } = (await snapshot("observer")).json();
    for (const uid of ["delta", "echo"]) {
      expect(users).toContainEqual({ uid, email: uid + "-new@example.test", assignmentColor: null });
    }
  } finally {
    socket.close();
    service.server.closeAllConnections();
    await service.close();
  }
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
    await alpha("update_list", { listId, access: "Shared" });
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

test("remote MCP discovers OAuth, authorizes a family account and rotates and revokes tokens", async () => {
  const verify = async (authorization?: string) => {
    const uid = authorization?.match(/^Bearer (alpha|bravo)$/)?.[1];
    if (!uid) throw new HttpError(403, "Account rejected");
    return { uid, email: uid + "@example.test" };
  };
  const changes = new ChangeStream();
  const service = api(db, verify, changes);
  const previous = process.env.FAMILY_EMAILS;
  process.env.FAMILY_EMAILS = "alpha@example.test,bravo@example.test";
  const client = new Client({ name: "test", version: "1" });
  try {
    const origin = "https://organizer.example.test";
    const serverUrl = new URL(origin + "/mcp");
    const config = oauthConfig({ origin, FIREBASE_PROJECT_ID: "demo", WORGANIZER_FIREBASE_API_KEY: "test" })!;
    registerMcp(service, db, verify, config, changes.notify);
    await service.listen({ host: "127.0.0.1", port: 0 });
    await once(openSocket(service, "Bearer outsider"), "error");
    const fetchFn = async (input: string | URL, init?: RequestInit) => {
      const request = new Request(String(input), init);
      const url = new URL(request.url);
      expect(url.origin).toBe(origin);
      const response = await service.inject({
        method: request.method as "GET" | "POST",
        url: url.pathname + url.search,
        headers: Object.fromEntries(request.headers),
        payload: request.body ? await request.text() : undefined,
      });
      return new Response(response.statusCode === 204 ? null : response.body, {
        status: response.statusCode, headers: response.headers as Record<string, string>,
      });
    };
    const unauthorized = await fetchFn(serverUrl, { method: "POST" });
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("www-authenticate")).toContain(origin + "/.well-known/oauth-protected-resource/mcp");
    const register = (redirect: string) => fetchFn(origin + "/register", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ redirect_uris: [redirect], token_endpoint_auth_method: "client_secret_post" }),
    });
    expect((await register("https://example.test/redirect")).status).toBe(400);
    const claude = await register("https://claude.ai/api/mcp/auth_callback");
    expect(claude.status).toBe(201);
    const credentials = await claude.json() as { client_id: string; client_secret: string };
    const exchangeSecret = (client_secret: string) => fetchFn(origin + "/token", {
      method: "POST", body: new URLSearchParams({
        client_id: credentials.client_id, client_secret, grant_type: "refresh_token", refresh_token: "invalid",
      }),
    });
    expect((await exchangeSecret("invalid")).status).toBe(401);
    expect((await exchangeSecret(credentials.client_secret)).status).toBe(400);
    let registration: OAuthClientInformationMixed | undefined;
    let tokens: OAuthTokens | undefined;
    let login!: URL;
    let verifier!: string;
    const redirectUrl = "https://chatgpt.com/connector_platform_oauth_redirect";
    const provider: OAuthClientProvider = {
      redirectUrl, clientMetadata: { redirect_uris: [redirectUrl], token_endpoint_auth_method: "none" },
      state: () => "test-state",
      clientInformation: () => registration, saveClientInformation: value => { registration = value; },
      tokens: () => tokens, saveTokens: value => { tokens = value; },
      codeVerifier: () => verifier, saveCodeVerifier: value => { verifier = value; },
      redirectToAuthorization: url => { login = url; },
    };
    const options = { serverUrl, fetchFn };
    expect(await auth(provider, options)).toBe("REDIRECT");
    expect(login.searchParams.get("resource")).toBe(serverUrl.href);
    const invalidTarget = new URL(login);
    invalidTarget.searchParams.set("resource", origin + "/v1");
    expect((await fetchFn(invalidTarget)).status).toBe(400);
    const page = await (await fetchFn(login)).text();
    expect(page).toContain("signInWithPopup");
    const requestId = page.match(/"requestId":"([^"]+)"/)![1];
    const approve = (idToken: string) => fetchFn(origin + "/authorize", {
      method: "POST", headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ requestId, idToken }),
    });
    expect((await approve("outsider")).status).toBe(403);
    const callback = new URL((await (await approve("alpha")).json() as { redirect: string }).redirect);
    expect(callback.searchParams.get("state")).toBe("test-state");
    expect(callback.searchParams.get("iss")).toBe(origin);
    expect((await approve("bravo")).status).toBe(400);
    const authorizationCode = callback.searchParams.get("code")!;
    const exchange = { ...options, authorizationCode };
    const validVerifier = verifier;
    verifier = "x".repeat(43);
    await expect(auth(provider, exchange)).rejects.toThrow();
    verifier = validVerifier;
    expect(await auth(provider, exchange)).toBe("AUTHORIZED");
    await expect(auth(provider, exchange)).rejects.toThrow();
    const first = tokens!;
    await client.connect(new StreamableHTTPClientTransport(serverUrl, {
      fetch: fetchFn, requestInit: { headers: { authorization: "Bearer " + first.access_token } },
    }));
    expect((await client.listTools()).tools).toHaveLength(9);
    const { socket } = await subscribe(service, "Bearer alpha");
    const event = once(socket, "message");
    const result = await client.callTool({ name: "create_list", arguments: { name: "Private notes" } });
    expect(JSON.parse((await event)[0].data)).toEqual({ type: "organizer-changed" });
    socket.close();
    expect(result.isError).toBeUndefined();
    expect((await readOrganizer(db, "bravo")).lists.some(list => list.name === "Private notes")).toBe(false);
    expect((await readOrganizer(db, "alpha")).lists.some(list => list.name === "Private notes")).toBe(true);
    expect(await auth(provider, options)).toBe("AUTHORIZED");
    const check = (token: string) => fetchFn(serverUrl, { headers: { authorization: "Bearer " + token } });
    expect((await check(first.access_token)).status).toBe(401);
    expect(tokens!.access_token === first.access_token).toBe(false);
    expect((await check(tokens!.access_token)).status).toBe(405);
    process.env.FAMILY_EMAILS = "bravo@example.test";
    expect((await check(tokens!.access_token)).status).toBe(401);
    process.env.FAMILY_EMAILS = "alpha@example.test,bravo@example.test";
    const revoke = await fetchFn(origin + "/revoke", {
      method: "POST", body: new URLSearchParams({ client_id: registration!.client_id, token: tokens!.refresh_token! }),
    });
    expect(revoke.status).toBe(200);
    expect((await check(tokens!.access_token)).status).toBe(401);
  } finally {
    if (previous === undefined) delete process.env.FAMILY_EMAILS;
    else process.env.FAMILY_EMAILS = previous;
    await client.close();
    await service.close();
  }
});

test("remote MCP requires an explicit HTTPS origin in production", () => {
  const env = { NODE_ENV: "production", FIREBASE_PROJECT_ID: "demo", WORGANIZER_FIREBASE_API_KEY: "test" };
  expect(oauthConfig(env)).toBeUndefined();
  expect(oauthConfig({ ...env, origin: "https://organizer.example.test/" })?.origin).toBe("https://organizer.example.test");
  for (const origin of ["http://localhost", "https://example.test/mcp", "https://example.test/?x=1", "https://user@example.test"]) {
    expect(() => oauthConfig({ ...env, origin })).toThrow();
  }
});
