import { z } from "zod";
import type { Routes } from "./api";
import { fid } from "./schema";

export const deviceRoutes: Routes = async (app, { db }) => {
  const options = { schema: { params: z.object({ fid }) } };
  app.put("/devices/:fid", options, async ({ user, params }, reply) => {
    await db.insertInto("devices").values({ fid: params.fid, user_id: user.uid })
      .onConflict(c => c.column("fid").doUpdateSet({ user_id: user.uid, registered_at: new Date() })
        .where("devices.user_id", "!=", user.uid))
      .execute();
    return reply.code(204).send();
  });
  app.delete("/devices/:fid", options, async ({ user, params }, reply) => {
    await db.deleteFrom("devices").where("fid", "=", params.fid).where("user_id", "=", user.uid).execute();
    return reply.code(204).send();
  });
};
