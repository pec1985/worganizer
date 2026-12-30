import { sql } from "kysely";
import type { Db } from "./db";
import type { FidMessage } from "firebase-admin/messaging";

type Send = (message: FidMessage) => Promise<unknown>;

export async function sendReminders(db: Db, send: Send) {
  // Claim a short lease before contacting FCM. A crashed worker can retry after it expires.
  const pending = await db
    .with("due", q => q.selectFrom("week_items as w")
      .innerJoin("devices as d", join => join.on(eb =>
        eb("d.user_id", "=", eb.fn.coalesce("w.assignee_id", "w.created_by"))))
      .leftJoin("reminder_deliveries as r", join => join.onRef("r.item_id", "=", "w.id")
        .onRef("r.fid", "=", "d.fid").onRef("r.remind_at", "=", "w.remind_at"))
      .select(["w.id as item_id", "w.remind_at", "d.fid"])
      .where("d.reminders_enabled", "=", true)
      .where("w.archived_at", "is", null).where("w.completed", "=", false)
      .where("w.remind_at", "<=", sql<Date>`now()`).whereRef("d.registered_at", "<=", "w.remind_at")
      .where("r.sent_at", "is", null)
      .where(eb => eb.or([eb("r.attempts", "is", null), eb("r.attempts", "<", 5)]))
      .where(eb => eb.or([eb("r.retry_at", "is", null), eb("r.retry_at", "<=", sql<Date>`now()`)]))
      .orderBy("w.remind_at").limit(50))
    .with("claimed", q => q.insertInto("reminder_deliveries")
      .columns(["item_id", "fid", "remind_at", "attempts", "retry_at"])
      .expression(eb => eb.selectFrom("due").select(["item_id", "fid", "remind_at",
        sql<number>`1`.as("attempts"), sql<Date>`now() + interval '2 minutes'`.as("retry_at")]))
      .onConflict(c => c.columns(["item_id", "fid", "remind_at"]).doUpdateSet({
        attempts: sql<number>`reminder_deliveries.attempts + 1`,
        retry_at: sql<Date>`now() + interval '2 minutes' * power(2, reminder_deliveries.attempts)`,
      }).where("reminder_deliveries.sent_at", "is", null)
        .where("reminder_deliveries.retry_at", "<=", sql<Date>`now()`)
        .where("reminder_deliveries.attempts", "<", 5))
      .returning(["item_id", "fid", "remind_at"]))
    .selectFrom("claimed").innerJoin("week_items", "week_items.id", "claimed.item_id")
    .select(["claimed.item_id", "claimed.fid", "claimed.remind_at", "week_items.title"]).execute();
  for (const reminder of pending) {
    const { item_id, fid, remind_at, title } = reminder;
    try {
      await send({
        fid, notification: { title: "Worganizer", body: title },
        data: { itemId: item_id },
        apns: { payload: { aps: { sound: "default" } }, headers: { "apns-collapse-id": item_id } },
      });
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "messaging/registration-token-not-registered" || code === "messaging/invalid-registration-token") {
        await db.deleteFrom("devices").where("fid", "=", fid).execute();
      } else {
        console.error("Reminder delivery failed", code);
      }
      continue;
    }
    await db.updateTable("reminder_deliveries").set({ sent_at: new Date(), retry_at: null })
      .where("item_id", "=", item_id).where("fid", "=", fid).where("remind_at", "=", remind_at).execute();
  }
}
