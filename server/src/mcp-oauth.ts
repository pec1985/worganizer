import { createHash, randomBytes } from "node:crypto";
import { OAuthClientMetadataSchema } from "@modelcontextprotocol/sdk/shared/auth.js";
import { sql } from "kysely";
import { z } from "zod";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { ensureUser, type Authenticate } from "./api";
import { familyAllowed } from "./auth";
import type { Db } from "./db";
import { HttpError } from "./errors";
import { googleSignInPage, type FirebaseWebConfig } from "./google-sign-in";
import { handleMcp } from "./mcp-http";
import type { NotifyChange } from "./changes";

const callbacks = new Map([
  ["https://chatgpt.com/connector_platform_oauth_redirect", "ChatGPT"],
  ["https://claude.ai/api/mcp/auth_callback", "Claude"],
]);
const assistantOrigins = new Set([...callbacks.keys()].map(uri => new URL(uri).origin));
const methods = ["none", "client_secret_post", "client_secret_basic"] as const;
const grants = ["authorization_code", "refresh_token"];
const scope = "worganizer";
const accessSeconds = 3600;
const secret = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("base64url");
const expires = (seconds: number) => new Date(Date.now() + seconds * 1000);
const parameter = z.string().min(1).max(4096);
const registration = OAuthClientMetadataSchema.extend({
  redirect_uris: z.array(z.string()).length(1),
  token_endpoint_auth_method: z.enum(methods).default("client_secret_basic"),
  grant_types: z.array(z.enum(["authorization_code", "refresh_token"])).optional(),
  response_types: z.array(z.literal("code")).optional(),
  scope: z.literal(scope).optional(),
});
const authorization = z.object({
  client_id: parameter, redirect_uri: parameter, response_type: z.literal("code"),
  code_challenge_method: z.literal("S256"), code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  state: parameter.optional(), resource: parameter.optional(), scope: z.literal(scope).optional(),
});
const approval = z.union([
  z.strictObject({ requestId: parameter, idToken: z.string().min(1).max(12000) }),
  z.strictObject({ requestId: parameter, deny: z.literal(true) }),
]);
const tokenRequest = z.discriminatedUnion("grant_type", [
  z.object({
    grant_type: z.literal("authorization_code"), code: parameter, redirect_uri: parameter,
    code_verifier: z.string().regex(/^[a-zA-Z0-9._~-]{43,128}$/),
  }),
  z.object({ grant_type: z.literal("refresh_token"), refresh_token: parameter }),
]);

export function oauthConfig(env: NodeJS.ProcessEnv) {
  if (!env.origin) return;
  const url = URL.parse(env.origin);
  const local = env.NODE_ENV !== "production" && url?.protocol === "http:" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || (!local && url.protocol !== "https:") || url.href !== url.origin + "/") {
    throw new Error("Set origin to the public HTTPS origin without a path, query or credentials.");
  }
  const { FIREBASE_PROJECT_ID: projectId, WORGANIZER_FIREBASE_API_KEY: apiKey } = env;
  if (!projectId || !apiKey) throw new Error("Remote MCP requires FIREBASE_PROJECT_ID and WORGANIZER_FIREBASE_API_KEY.");
  return {
    origin: url.origin, apiKey, projectId,
    authDomain: env.WORGANIZER_FIREBASE_AUTH_DOMAIN ?? projectId + ".firebaseapp.com",
  };
}

async function authenticateClient(db: Db, request: FastifyRequest) {
  const body = request.body as Record<string, unknown> | undefined;
  const header = request.headers.authorization;
  let id = body?.client_id;
  let password = body?.client_secret;
  let method = password === undefined ? "none" : "client_secret_post";
  if (header) {
    const basic = header.match(/^Basic ([A-Za-z0-9+/]+=*)$/i);
    if (!basic || id !== undefined || password !== undefined) return;
    const credentials = Buffer.from(basic[1]!, "base64").toString().split(":");
    if (credentials.length !== 2) return;
    [id, password] = credentials;
    method = "client_secret_basic";
  }
  if (typeof id !== "string" || (password !== undefined && typeof password !== "string")) return;
  const client = db.selectFrom("mcp_clients").select(["id", "redirect_uri"])
    .where("id", "=", id).where("auth_method", "=", method);
  return (typeof password === "string"
    ? client.where("secret_hash", "=", hash(password))
    : client.where("secret_hash", "is", null)).executeTakeFirst();
}

export function registerMcp(app: FastifyInstance, db: Db, authenticate: Authenticate,
  config: FirebaseWebConfig & { origin: string }, notify?: NotifyChange) {
  const { origin } = config;
  const resource = origin + "/mcp";
  const metadataPath = "/.well-known/oauth-protected-resource/mcp";
  const metadata = {
    resource, resource_name: "Worganizer", authorization_servers: [origin],
    bearer_methods_supported: ["header"], scopes_supported: [scope],
  };
  app.register(async oauth => {
    oauth.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string", bodyLimit: 16384 },
      (_request, body, done) => {
        const params = new URLSearchParams(body as string);
        const values = Object.fromEntries(params);
        if (Object.keys(values).length !== params.size) return done(new HttpError(400, "invalid_request"));
        done(null, values);
      });
    oauth.addHook("onRequest", async (_request, reply) => {
      reply.header("Cache-Control", "no-store").header("Pragma", "no-cache")
        .header("Referrer-Policy", "no-referrer").header("X-Frame-Options", "DENY")
        .header("X-Content-Type-Options", "nosniff");
    });
    oauth.get(metadataPath, async () => metadata);
    oauth.get("/.well-known/oauth-protected-resource", async () => metadata);
    oauth.get("/.well-known/oauth-authorization-server", async () => ({
      issuer: origin, authorization_endpoint: origin + "/authorize", token_endpoint: origin + "/token",
      registration_endpoint: origin + "/register", revocation_endpoint: origin + "/revoke",
      response_types_supported: ["code"], grant_types_supported: grants, scopes_supported: [scope],
      token_endpoint_auth_methods_supported: methods, revocation_endpoint_auth_methods_supported: methods,
      code_challenge_methods_supported: ["S256"], authorization_response_iss_parameter_supported: true,
    }));

    oauth.post("/register", { bodyLimit: 16384 }, async (request, reply) => {
      const input = registration.safeParse(request.body);
      const redirect = input.data?.redirect_uris[0];
      if (!input.success || !redirect || !callbacks.has(redirect)) {
        return reply.code(400).send({ error: "invalid_client_metadata" });
      }
      const id = crypto.randomUUID();
      const method = input.data.token_endpoint_auth_method;
      const password = method === "none" ? undefined : secret();
      await db.insertInto("mcp_clients").values({
        id, redirect_uri: redirect, auth_method: method, secret_hash: password ? hash(password) : null,
      }).execute();
      return reply.code(201).send({
        client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000),
        client_name: callbacks.get(redirect), redirect_uris: [redirect],
        token_endpoint_auth_method: method, grant_types: grants, response_types: ["code"], scope,
        ...(password && { client_secret: password, client_secret_expires_at: 0 }),
      });
    });

    oauth.get("/authorize", async (request, reply) => {
      const input = authorization.safeParse(request.query);
      if (!input.success || (input.data.resource && input.data.resource !== resource)) {
        return reply.code(400).send({ error: "invalid_request" });
      }
      const params = input.data;
      const client = await db.selectFrom("mcp_clients").select("id")
        .where("id", "=", params.client_id).where("redirect_uri", "=", params.redirect_uri).executeTakeFirst();
      const assistant = callbacks.get(params.redirect_uri);
      if (!client || !assistant) return reply.code(400).send({ error: "invalid_client" });
      const requestId = secret();
      await db.deleteFrom("mcp_grants").where("expires_at", "<=", sql<Date>`now()`).execute();
      await db.insertInto("mcp_grants").values({
        id: hash(requestId), client_id: client.id, resource, state: params.state ?? null,
        challenge: params.code_challenge, expires_at: expires(600),
      }).execute();
      return reply.type("text/html; charset=utf-8").send(googleSignInPage(config, { assistant, requestId }));
    });

    oauth.post("/authorize", { bodyLimit: 16384 }, async (request, reply) => {
      const input = approval.safeParse(request.body);
      if (!input.success || request.headers.origin !== origin) return reply.code(400).send({ error: "invalid_request" });
      const pending = await db.selectFrom("mcp_grants").innerJoin("mcp_clients", "mcp_clients.id", "mcp_grants.client_id")
        .select(["mcp_grants.id", "state", "redirect_uri"]).where("mcp_grants.id", "=", hash(input.data.requestId))
        .where("resource", "=", resource).where("uid", "is", null).where("expires_at", ">", sql<Date>`now()`)
        .executeTakeFirst();
      if (!pending) return reply.code(400).send({ error: "invalid_request" });
      const redirect = new URL(pending.redirect_uri);
      redirect.searchParams.set("iss", origin);
      if (pending.state) redirect.searchParams.set("state", pending.state);
      if ("deny" in input.data) {
        await db.deleteFrom("mcp_grants").where("id", "=", pending.id).where("uid", "is", null).execute();
        redirect.searchParams.set("error", "access_denied");
      } else {
        const user = await authenticate("Bearer " + input.data.idToken);
        const code = secret();
        const rosterChanged = await db.transaction().execute(async tx => {
          const changed = await ensureUser(tx, user);
          const issued = await tx.updateTable("mcp_grants").set({
            uid: user.uid, email: user.email, state: null, code_hash: hash(code), expires_at: expires(120),
          }).where("id", "=", pending.id).where("uid", "is", null).where("expires_at", ">", sql<Date>`now()`)
            .returning("id").executeTakeFirst();
          // A concurrent approval or expiry must also roll back the user upsert.
          if (!issued) throw new HttpError(400, "invalid_request");
          return changed;
        });
        if (rosterChanged) notify?.();
        redirect.searchParams.set("code", code);
      }
      return { redirect: redirect.href };
    });

    oauth.post("/token", async (request, reply) => {
      const client = await authenticateClient(db, request);
      if (!client) return reply.code(401).send({ error: "invalid_client" });
      const input = tokenRequest.safeParse(request.body);
      const params = request.body as Record<string, unknown>;
      if (!input.success) return reply.code(400).send({ error: "invalid_request" });
      if (params.resource !== undefined && params.resource !== resource) return reply.code(400).send({ error: "invalid_target" });
      if (params.scope !== undefined && params.scope !== scope) return reply.code(400).send({ error: "invalid_scope" });
      const access = secret();
      const refresh = secret();
      let exchange = db.updateTable("mcp_grants").set({
        challenge: null, code_hash: null, access_hash: hash(access), refresh_hash: hash(refresh),
        access_expires_at: expires(accessSeconds), expires_at: expires(30 * 86400),
      }).where("client_id", "=", client.id).where("resource", "=", resource).where("expires_at", ">", sql<Date>`now()`);
      if (input.data.grant_type === "authorization_code") {
        if (input.data.redirect_uri !== client.redirect_uri) return reply.code(400).send({ error: "invalid_grant" });
        exchange = exchange.where("code_hash", "=", hash(input.data.code))
          .where("challenge", "=", hash(input.data.code_verifier));
      } else {
        exchange = exchange.where("refresh_hash", "=", hash(input.data.refresh_token));
      }
      const grant = await exchange.returning("email").executeTakeFirst();
      if (!grant?.email || !familyAllowed(grant.email)) return reply.code(400).send({ error: "invalid_grant" });
      return { access_token: access, token_type: "Bearer", expires_in: accessSeconds, refresh_token: refresh, scope };
    });

    oauth.post("/revoke", async (request, reply) => {
      const client = await authenticateClient(db, request);
      if (!client) return reply.code(401).send({ error: "invalid_client" });
      const input = z.object({ token: parameter }).safeParse(request.body);
      if (!input.success) return reply.code(400).send({ error: "invalid_request" });
      const digest = hash(input.data.token);
      await db.deleteFrom("mcp_grants").where("client_id", "=", client.id).where("resource", "=", resource)
        .where(eb => eb.or([eb("access_hash", "=", digest), eb("refresh_hash", "=", digest)])).execute();
      return reply.code(200).send();
    });

    oauth.route({
      method: ["POST", "GET", "DELETE"], url: "/mcp",
      async onRequest(request, reply) {
        const source = request.headers.origin;
        if (source && source !== origin && !assistantOrigins.has(source)) {
          return reply.code(403).send({ error: "invalid_origin" });
        }
        const token = request.headers.authorization?.match(/^Bearer (\S+)$/i)?.[1];
        const grant = token && await db.selectFrom("mcp_grants").innerJoin("users", "users.uid", "mcp_grants.uid")
          .select(["users.uid", "users.email"]).whereRef("users.email", "=", "mcp_grants.email")
          .where("resource", "=", resource).where("access_hash", "=", hash(token))
          .where("access_expires_at", ">", sql<Date>`now()`).executeTakeFirst();
        if (!grant || !familyAllowed(grant.email)) {
          const error = token ? ', error="invalid_token"' : "";
          return reply.header("WWW-Authenticate", `Bearer resource_metadata="${origin + metadataPath}", scope="${scope}"${error}`)
            .code(401).send({ error: "unauthorized" });
        }
        request.user = grant;
      },
      async handler(request, reply) {
        if (request.method !== "POST") return reply.header("Allow", "POST").code(405).send();
        return handleMcp(db, request.user.uid, request, resource, notify);
      },
    });
  });
}
