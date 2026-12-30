import Fastify from "fastify";
import { validatorCompiler, type FastifyPluginAsyncZod, type ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import type { User } from "./auth";
import type { Db } from "./db";
import { readLists, listRoutes } from "./lists";
import { readWeek, rollover, weekRoutes } from "./week";
import { deviceRoutes } from "./devices";
import { assignmentColor } from "./schema";
import websocket from "@fastify/websocket";
import { ChangeStream, readMembers, readRevisions, type NotifyChange } from "./changes";

declare module "fastify" {
  interface FastifyRequest {
    user: User;
  }
}

export type Routes = FastifyPluginAsyncZod<{ db: Db; notify?: NotifyChange }>;
export type Authenticate = (authorization?: string) => Promise<User>;

export async function ensureUser(db: Db, user: User) {
  const changed = await db.insertInto("users").values(user)
    .onConflict(c => c.column("uid").doUpdateSet({ email: user.email }).where("users.email", "!=", user.email))
    .returning("uid").executeTakeFirst();
  return Boolean(changed);
}

export async function sync(db: Db, uid: string, notify?: NotifyChange) {
  const { advanced, snapshot } = await db.transaction().execute(async tx => {
    const advanced = await rollover(tx);
    const users = await readMembers(tx);
    return { advanced, snapshot: { uid, users, week: await readWeek(tx), lists: await readLists(tx, uid) } };
  });
  if (advanced) notify?.();
  return snapshot;
}

export async function setColor(db: Db, uid: string, color: z.infer<typeof assignmentColor>, notify?: NotifyChange) {
  await db.updateTable("users").set({ assignment_color: color }).where("uid", "=", uid).execute();
  notify?.();
}

export function api(db: Db, authenticate: Authenticate, changes = new ChangeStream()) {
  const { notify } = changes;
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024 });
  app.register(websocket, { options: { maxPayload: 1024 } });
  app.setValidatorCompiler(validatorCompiler);
  app.get("/health", async () => {
    await sql`SELECT 1`.execute(db);
    return { ok: true };
  });
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof Error && "statusCode" in error && typeof error.statusCode === "number" && error.statusCode < 500) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    console.error("Request failed", request.method, error instanceof Error ? error.name : "Unknown error");
    return reply.code(500).send({ error: "Internal server error" });
  });

  app.register(async family => {
    family.addHook("onRequest", async (request, reply) => {
      request.user = await authenticate(request.headers.authorization);
      reply.header("Cache-Control", "private, no-store");
    });
    family.get("/revisions", async ({ user }) => readRevisions(db, user.uid));
    family.get("/changes", { websocket: true }, (socket, { user }) => {
      void changes.subscribe(socket, db, user.uid);
    });
    family.addHook("preHandler", async request => {
      if (await ensureUser(db, request.user)) notify();
    });
    family.withTypeProvider<ZodTypeProvider>().put("/assignment-color", {
      schema: { body: z.object({
        color: assignmentColor,
      }).strict() },
    }, async ({ user, body }, reply) => {
      await setColor(db, user.uid, body.color, notify);
      return reply.code(204).send();
    });
    family.get("/sync", async ({ user }) => sync(db, user.uid, notify));
    family.register(weekRoutes, { db, notify });
    family.register(listRoutes, { db, notify });
    family.register(deviceRoutes, { db });
  }, { prefix: "/v1" });
  return app;
}
