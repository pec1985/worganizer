import Fastify from "fastify";
import { validatorCompiler, type FastifyPluginAsyncZod, type ZodTypeProvider } from "fastify-type-provider-zod";
import { sql } from "kysely";
import { z } from "zod";
import type { User } from "./auth";
import type { Db } from "./db";
import { readLists, listRoutes } from "./lists";
import { readWeek, weekRoutes } from "./week";
import { deviceRoutes } from "./devices";
import { assignmentColor } from "./schema";
import type { NotifyChange } from "./changes";

declare module "fastify" {
  interface FastifyRequest {
    user: User;
  }
}

export type Routes = FastifyPluginAsyncZod<{ db: Db; notify?: NotifyChange }>;
export type Authenticate = (authorization?: string) => Promise<User>;

export async function ensureUser(db: Db, user: User) {
  await db.insertInto("users").values(user)
    .onConflict(c => c.column("uid").doUpdateSet({ email: user.email }).where("users.email", "!=", user.email))
    .execute();
}

export async function sync(db: Db, uid: string) {
  return db.transaction().execute(async tx => {
    await sql`SELECT advance_week(now())`.execute(tx);
    const users = await tx.selectFrom("users")
      .select(["uid", "email", "assignment_color as assignmentColor"]).orderBy("email").execute();
    return { uid, users, week: await readWeek(tx), lists: await readLists(tx, uid) };
  });
}

export async function setColor(db: Db, uid: string, color: z.infer<typeof assignmentColor>) {
  await db.updateTable("users").set({ assignment_color: color }).where("uid", "=", uid).execute();
}

export function api(db: Db, authenticate: Authenticate, notify?: NotifyChange) {
  const app = Fastify({ bodyLimit: 2 * 1024 * 1024 });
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
    family.get("/revisions", async ({ user }) => {
      const { revision } = await db.selectFrom("family_week").select("revision").executeTakeFirstOrThrow();
      const lists = await db.selectFrom("lists").select(["id", "revision"])
        .where(eb => eb.or([eb("access", "=", "Shared"), eb("owner_id", "=", user.uid)]))
        .execute();
      return { week: revision, lists };
    });
    family.addHook("preHandler", async request => ensureUser(db, request.user));
    family.withTypeProvider<ZodTypeProvider>().put("/assignment-color", {
      schema: { body: z.object({
        color: assignmentColor,
      }).strict() },
    }, async ({ user, body }, reply) => {
      await setColor(db, user.uid, body.color);
      return reply.code(204).send();
    });
    family.get("/sync", async ({ user }) => sync(db, user.uid));
    family.register(weekRoutes, { db, notify });
    family.register(listRoutes, { db, notify });
    family.register(deviceRoutes, { db });
  }, { prefix: "/v1" });
  return app;
}
