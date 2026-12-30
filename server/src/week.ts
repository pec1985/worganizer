import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import type { Routes } from "./api";
import type { NotifyChange } from "./changes";
import { validateAssignees, type Db } from "./db";
import { HttpError } from "./errors";
import { days, schedule, week, type Schedule, type Week } from "./schema";

export async function rollover(db: Db) {
  const result = await sql`SELECT advance_week(now()) WHERE
    EXISTS (SELECT 1 FROM family_week WHERE next_rollover <= now())
    OR EXISTS (SELECT 1 FROM week_items WHERE archived_at IS NULL AND archive_due <= now())`.execute(db);
  return result.rows.length > 0;
}

export async function readWeek(db: Db) {
  // PostgreSQL uses one snapshot per statement at READ COMMITTED.
  const week = await db.selectFrom("family_week").select([
    "revision", "time_zone as timeZone", "next_rollover as nextRollover",
    sql<string>`to_char(sunday_at, 'HH24:MI')`.as("sundayAt"),
    sql<string>`to_char(monday_at, 'HH24:MI')`.as("mondayAt"),
  ]).select(eb => jsonArrayFrom(eb.selectFrom("week_items")
    .select(["id", "title", "day", "completed", "position", "created_by as createdBy", "assignee_id as assignedTo", "remind_at as remindAt"])
    .where("archived_at", "is", null).orderBy(sql`array_position(${days}::text[], day)`)
    .orderBy("position").orderBy("created_at").orderBy("id")).as("items"))
    .executeTakeFirstOrThrow();
  // JSON aggregation returns reminder timestamps as strings.
  return {
    ...week,
    items: week.items.map(item => ({ ...item, remindAt: item.remindAt ? new Date(item.remindAt) : null })),
  };
}

async function saveSchedule(db: Db, { timeZone, sundayAt, mondayAt }: Schedule) {
  const zone = await sql`SELECT 1 FROM pg_timezone_names WHERE name = ${timeZone}`.execute(db);
  if (!zone.rows.length) throw new HttpError(422, "Unknown time zone");
  await db.updateTable("family_week").set({
    time_zone: timeZone, sunday_at: sundayAt, monday_at: mondayAt,
    next_rollover: sql<Date>`next_sunday(now(), ${timeZone}, ${sundayAt}::time)`,
  }).execute();
}

async function saveItems(db: Db, uid: string, items: Week["items"]) {
  const ids = items.map(item => item.id);
  await validateAssignees(db, items);
  // Only omitted active rows are explicit deletions. Archived completions stay in Postgres.
  const remove = db.deleteFrom("week_items").where("archived_at", "is", null);
  if (!ids.length) return remove.execute();
  const archived = await db.selectFrom("week_items").select("id")
    .where("archived_at", "is not", null).where("id", "in", ids).executeTakeFirst();
  if (archived) throw new HttpError(422, "An archived item ID cannot be reused");
  await remove.where("id", "not in", ids).execute();
  await db.insertInto("week_items").values(items.map(item => ({
    id: item.id, title: item.title, position: item.position, day: item.day, completed: item.completed,
    created_by: uid, assignee_id: item.assignedTo, remind_at: item.remindAt ? new Date(item.remindAt) : null,
  }))).onConflict(c => c.column("id").doUpdateSet(eb => ({
    title: eb.ref("excluded.title"), position: eb.ref("excluded.position"), day: eb.ref("excluded.day"),
    completed: eb.ref("excluded.completed"), assignee_id: eb.ref("excluded.assignee_id"),
    remind_at: eb.ref("excluded.remind_at"),
    archive_due: sql<Date | null>`CASE WHEN excluded.completed AND excluded.day = week_items.day THEN week_items.archive_due END`,
  })).where("week_items.archived_at", "is", null)).execute();
}

async function updateWeek(db: Db, revision: number, write: (tx: Db) => Promise<unknown>) {
  return db.transaction().execute(async tx => {
    await sql`SELECT advance_week(now())`.execute(tx);
    const current = await tx.selectFrom("family_week").select("revision").executeTakeFirstOrThrow();
    if (current.revision !== revision) throw new HttpError(409, "Refresh /v1/sync before retrying");
    await write(tx);
    await tx.updateTable("family_week").set({ revision: revision + 1 }).execute();
    return readWeek(tx);
  });
}

export async function writeWeek(db: Db, uid: string, input: Week, notify?: NotifyChange) {
  const result = await updateWeek(db, input.revision, tx => saveItems(tx, uid, input.items));
  notify?.();
  return result;
}

export async function writeSchedule(db: Db, input: Schedule, notify?: NotifyChange) {
  const result = await updateWeek(db, input.revision, tx => saveSchedule(tx, input));
  notify?.();
  return result;
}

export const weekRoutes: Routes = async (app, { db, notify }) => {
  app.put("/week", { schema: { body: week } }, async ({ body, user }) =>
    writeWeek(db, user.uid, body, notify));
  app.put("/week/schedule", { schema: { body: schedule } }, async ({ body }) =>
    writeSchedule(db, body, notify));
};
