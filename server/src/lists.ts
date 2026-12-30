import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import type { Routes } from "./api";
import type { NotifyChange } from "./changes";
import { validateAssignees, type Db } from "./db";
import { HttpError } from "./errors";
import { id, list, type List } from "./schema";

// Older clients expect the roster in each list. Access follows the list's visibility.
const memberUids = sql<string[]>`CASE WHEN lists.access = 'Shared' THEN
  ARRAY(SELECT uid FROM users WHERE uid <> lists.owner_id ORDER BY uid)
  ELSE ARRAY[]::text[]
END`.as("memberUids");

export async function readLists(db: Db, uid: string) {
  return db.selectFrom("lists")
    .select(["id", "owner_id as ownerUid", "name", "access", "revision", memberUids])
    .select(eb => jsonArrayFrom(eb.selectFrom("list_items")
      .select(["id", "title", "completed", "position", "assignee_id as assignedTo"])
      .whereRef("list_id", "=", "lists.id").orderBy("position").orderBy("created_at").orderBy("id")).as("items"))
    .where(eb => eb.or([eb("access", "=", "Shared"), eb("owner_id", "=", uid)]))
    .orderBy("is_shopping", "desc").orderBy("created_at").orderBy("id").execute();
}

async function saveItems(db: Db, listId: string, items: List["items"]) {
  const remove = db.deleteFrom("list_items").where("list_id", "=", listId);
  if (!items.length) return remove.execute();
  await remove.where("id", "not in", items.map(i => i.id)).execute();
  await db.insertInto("list_items").values(items.map(item => ({
    list_id: listId, id: item.id, title: item.title, position: item.position,
    completed: item.completed, assignee_id: item.assignedTo,
  }))).onConflict(c => c.columns(["list_id", "id"]).doUpdateSet(eb => ({
    title: eb.ref("excluded.title"), position: eb.ref("excluded.position"),
    completed: eb.ref("excluded.completed"), assignee_id: eb.ref("excluded.assignee_id"),
  }))).execute();
}

async function saveList(db: Db, uid: string, listId: string, input: List) {
  const current = await db.selectFrom("lists").selectAll()
    .where("id", "=", listId).forUpdate().executeTakeFirst();
  if (current?.is_shopping) {
    if (input.name !== "Shopping" || input.access !== "Shared") {
      throw new HttpError(403, "Shopping is shared by the whole family");
    }
  } else if (current && uid !== current.owner_id) {
    if (current.access !== "Shared") throw new HttpError(404, "List not found");
    if (current.name !== input.name || current.access !== input.access) {
      throw new HttpError(403, "Only the owner can change list settings");
    }
  }
  if ((current?.revision ?? 0) !== input.revision) throw new HttpError(409, "Refresh /v1/sync before retrying");
  if (input.access === "Private" && (input.memberUids.length || input.items.some(item => item.assignedTo))) {
    throw new HttpError(422, "Private lists cannot have members or assignments");
  }
  await validateAssignees(db, input.items);
  const settings = { name: input.name, access: input.access, revision: input.revision + 1 };
  if (current) {
    await db.updateTable("lists").set(settings).where("id", "=", listId).execute();
  } else {
    const created = await db.insertInto("lists").values({ id: listId, owner_id: uid, ...settings })
      .onConflict(c => c.column("id").doNothing()).returning("id").executeTakeFirst();
    if (!created) throw new HttpError(409, "List ID already in use");
  }
  await saveItems(db, listId, input.items);
  const shared = current?.access === "Shared" || input.access === "Shared";
  return { revision: settings.revision, privateOwner: shared ? undefined : uid };
}

export async function writeList(db: Db, uid: string, listId: string, input: List, notify?: NotifyChange) {
  const { revision, privateOwner } = await db.transaction().execute(tx => saveList(tx, uid, listId, input));
  notify?.(privateOwner);
  return { id: listId, revision };
}

export async function deleteList(db: Db, uid: string, listId: string, revision: number, notify?: NotifyChange) {
  const access = await db.transaction().execute(async tx => {
    const current = await tx.selectFrom("lists").select(["revision", "is_shopping", "access"])
      .where("id", "=", listId).where("owner_id", "=", uid).forUpdate().executeTakeFirst();
    if (!current) throw new HttpError(404, "List not found");
    if (current.is_shopping) throw new HttpError(403, "The family Shopping list cannot be deleted");
    if (current.revision !== revision) throw new HttpError(409, "Refresh /v1/sync before retrying");
    await tx.deleteFrom("lists").where("id", "=", listId).execute();
    return current.access;
  });
  notify?.(access === "Private" ? uid : undefined);
}

export const listRoutes: Routes = async (app, { db, notify }) => {
  const params = z.object({ id });
  app.put("/lists/:id", { schema: { params, body: list } }, async ({ user, params, body }, reply) => {
    const result = await writeList(db, user.uid, params.id, body, notify);
    return reply.code(body.revision === 0 ? 201 : 200).send(result);
  });
  app.delete("/lists/:id", { schema: { params } }, async ({ user, params, headers }, reply) => {
    const revision = headers["if-match"]?.match(/^"(\d+)"$/);
    if (!revision) throw new HttpError(428, "Send the list revision in If-Match");
    await deleteList(db, user.uid, params.id, Number(revision[1]), notify);
    return reply.code(204).send();
  });
};
