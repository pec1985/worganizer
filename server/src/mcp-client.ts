import { z } from "zod";
import { homedir } from "node:os";
import { join } from "node:path";
import { HttpError } from "./errors";
import { id, list, schedule, uid, week, type List, type Week, type Schedule, assignmentColor } from "./schema";

export const snapshot = z.object({
  uid,
  users: z.array(z.object({ uid, email: z.string(), assignmentColor: z.string().nullable() })),
  week: week.extend({ ...schedule.shape, nextRollover: z.string() }),
  lists: z.array(list.extend({ id, ownerUid: uid })),
});

export type Snapshot = z.infer<typeof snapshot>;

export type OrganizerClient = {
  sync(): Promise<Snapshot>;
  writeWeek(input: Week): Promise<unknown>;
  writeSchedule(input: Schedule): Promise<unknown>;
  writeList(id: string, input: List): Promise<unknown>;
  deleteList(id: string, revision: number): Promise<unknown>;
  setColor(color: z.infer<typeof assignmentColor>): Promise<unknown>;
};

export const sessionPath = join(homedir(), ".config", "worganizer", "mcp.json");
export const sessionSchema = z.object({
  WORGANIZER_API_URL: z.string().url(),
  WORGANIZER_FIREBASE_API_KEY: z.string().min(1),
  WORGANIZER_REFRESH_TOKEN: z.string().min(1),
});

export async function configuredClient(env: NodeJS.ProcessEnv) {
  if (env.WORGANIZER_LOCAL_USER || env.WORGANIZER_ID_TOKEN || env.WORGANIZER_REFRESH_TOKEN) {
    return organizerClient(env);
  }
  const file = Bun.file(sessionPath);
  if (!await file.exists()) throw new Error("Run bun run mcp:login or configure Worganizer credentials.");
  const session = sessionSchema.safeParse(await file.json().catch(() => null));
  if (!session.success) throw new Error("Invalid saved session. Run bun run mcp:login again.");
  return organizerClient(session.data);
}

async function signInLocally(user: string) {
  const profile = { sub: user, email: user + "@example.test", email_verified: true };
  const postBody = new URLSearchParams({ providerId: "google.com", id_token: JSON.stringify(profile) });
  const response = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithIdp?key=local", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ requestUri: "http://localhost", postBody: postBody.toString(), returnSecureToken: true }),
    redirect: "error",
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new HttpError(401, "Local sign-in failed. Check the Firebase Auth emulator.");
  return z.object({ idToken: z.string() }).parse(await response.json()).idToken;
}

function credentials(env: NodeJS.ProcessEnv) {
  const local = env.WORGANIZER_LOCAL_USER;
  const key = env.WORGANIZER_FIREBASE_API_KEY;
  let refresh = env.WORGANIZER_REFRESH_TOKEN;
  let token = env.WORGANIZER_ID_TOKEN;
  if (local && (env.NODE_ENV === "production" || !["alpha", "bravo"].includes(local) || token || refresh)) {
    throw new Error("Use alpha or bravo exclusively for local emulator access.");
  }
  if (!local && (refresh ? !key || token : !token)) {
    throw new Error("Set WORGANIZER_ID_TOKEN or both WORGANIZER_FIREBASE_API_KEY and WORGANIZER_REFRESH_TOKEN.");
  }
  let expires = Infinity;
  let pending: Promise<string> | undefined;
  async function renew() {
    if (local) {
      token = await signInLocally(local);
      expires = Date.now() + 55 * 60000;
      return token;
    }
    if (!key || !refresh) throw new HttpError(401, "Firebase session expired. Sign in again.");
    const response = await fetch("https://securetoken.googleapis.com/v1/token?key=" + encodeURIComponent(key), {
      method: "POST",
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refresh }),
      redirect: "error",
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new HttpError(401, "Firebase session refresh failed. Sign in again.");
    const result = z.object({ id_token: z.string(), refresh_token: z.string(), expires_in: z.coerce.number() })
      .parse(await response.json());
    refresh = result.refresh_token;
    expires = Date.now() + result.expires_in * 1000 - 60000;
    token = result.id_token;
    return token;
  }
  return async () => {
    if (token && Date.now() < expires) return token;
    return pending ??= renew().finally(() => { pending = undefined; });
  };
}

export function organizerClient(env: NodeJS.ProcessEnv): OrganizerClient {
  const url = env.WORGANIZER_LOCAL_USER ? "http://127.0.0.1:3101" : env.WORGANIZER_API_URL;
  if (!url || !URL.canParse(url)) throw new Error("Set WORGANIZER_API_URL to the Worganizer API address.");
  const base = new URL(url);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
  if (!(base.protocol === "https:" || (loopback && base.protocol === "http:")) ||
      base.username || base.password || base.search || base.hash) {
    throw new Error("Use an HTTPS API URL or loopback HTTP without credentials or query parameters.");
  }
  const getToken = credentials(env);
  async function request(path: string, method: string, body?: unknown, revision?: number) {
    const headers = new Headers({ authorization: "Bearer " + await getToken() });
    if (body !== undefined) headers.set("content-type", "application/json");
    if (revision !== undefined) headers.set("if-match", '"' + revision + '"');
    const response = await fetch(base.href.replace(/\/$/, "") + "/v1/" + path, {
      method, headers, body: JSON.stringify(body), redirect: "error", signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      if (response.status === 409) throw new HttpError(409, "Data changed. Call get_organizer and review before retrying.");
      if (response.status === 401) throw new HttpError(401, "Firebase session invalid or expired. Sign in again.");
      const error = z.object({ error: z.string() }).safeParse(await response.json().catch(() => null));
      throw new HttpError(response.status, error.data?.error ?? "Worganizer API rejected the request.");
    }
    if (response.status !== 204) return response.json();
  }
  return {
    sync: async () => snapshot.parse(await request("sync", "GET")),
    writeWeek: input => request("week", "PUT", input),
    writeSchedule: input => request("week/schedule", "PUT", input),
    writeList: (id, input) => request("lists/" + id, "PUT", input),
    setColor: color => request("assignment-color", "PUT", { color }),
    deleteList: (id: string, revision: number) => request("lists/" + id, "DELETE", undefined, revision),
  };
}
