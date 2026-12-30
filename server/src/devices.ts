import { z } from "zod";
import type { Routes } from "./api";
import { fid } from "./schema";

export const deviceRoutes: Routes = async (app, { db }) => {
  const options = { schema: { params: z.object({ fid }) } };
  const body = z.object({ reminders: z.boolean().default(true) }).optional();
  app.put("/devices/:fid", { schema: { ...options.schema, body } }, async (request, reply) => {
    const { user, params } = request;
    const reminders_enabled = request.body?.reminders ?? true;
    await db.insertInto("devices").values({ fid: params.fid, user_id: user.uid, reminders_enabled })
      .onConflict(c => c.column("fid").doUpdateSet({ user_id: user.uid, registered_at: new Date(), reminders_enabled })
        .where(eb => eb.or([
          eb("devices.user_id", "!=", user.uid), eb("devices.reminders_enabled", "!=", reminders_enabled),
        ])))
      .execute();
    return reply.code(204).send();
  });
  app.delete("/devices/:fid", options, async ({ user, params }, reply) => {
    await db.deleteFrom("devices").where("fid", "=", params.fid).where("user_id", "=", user.uid).execute();
    return reply.code(204).send();
  });
};
