import { sql } from "kysely";
import { jsonArrayFrom } from "kysely/helpers/postgres";
import { z } from "zod";
import type { Routes } from "./api";
import type { Db } from "./db";
import { HttpError } from "./errors";
import { id, list, type List } from "./schema";

const memberUids = sql<string[]>`CASE WHEN lists.is_shopping THEN
  ARRAY(SELECT uid FROM users WHERE uid <> lists.owner_id ORDER BY uid)
  ELSE ARRAY(SELECT user_id FROM list_members WHERE list_id = lists.id ORDER BY user_id)
END`.as("memberUids");

export async function readLists(db: Db, uid: string) {
  return db.selectFrom("lists")
    .select(["id", "owner_id as ownerUid", "name", "access", "revision", memberUids])
    .select(eb => jsonArrayFrom(eb.selectFrom("list_items")
      .select(["id", "title", "completed", "position", "assignee_id as assignedTo"])
      .whereRef("list_id", "=", "lists.id").orderBy("position").orderBy("created_at").orderBy("id")).as("items"))
    .where(eb => eb.or([
      eb("is_shopping", "=", true),
      eb("owner_id", "=", uid),
      eb.and([eb("access", "=", "Shared"), eb.exists(eb.selectFrom("list_members")
        .select("user_id").whereRef("list_id", "=", "lists.id").where("user_id", "=", uid))]),
    ])).orderBy("is_shopping", "desc").orderBy("created_at").orderBy("id").execute();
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

async function validateMembers(db: Db, owner: string, input: List) {
  const members = input.memberUids;
  if (members.includes(owner) || (input.access === "Private" && members.length)) {
    throw new HttpError(422, "Only shared lists can include other users");
  }
  if (input.items.some(item => item.assignedTo && (input.access === "Private" ||
      (item.assignedTo !== owner && !members.includes(item.assignedTo))))) {
    throw new HttpError(422, "Assignments require a shared list and a list member or owner");
  }
  if (members.length) {
    const users = await db.selectFrom("users").select("uid").where("uid", "in", members).execute();
    if (users.length !== members.length) throw new HttpError(422, "Unknown list member");
  }
}

async function saveList(db: Db, uid: string, listId: string, input: List) {
  const current = await db.selectFrom("lists").selectAll().select(memberUids)
    .where("id", "=", listId).forUpdate().executeTakeFirst();
  const owner = current?.owner_id ?? uid;
  if (current?.is_shopping) {
    if (input.name !== "Shopping" || input.access !== "Shared") {
      throw new HttpError(403, "Shopping is shared by the whole family");
    }
    // Membership follows family sign-ins, even if the client has an older roster.
    input = { ...input, memberUids: current.memberUids };
  } else if (current && uid !== owner) {
    if (current.access !== "Shared" || !current.memberUids.includes(uid)) throw new HttpError(404, "List not found");
    if (current.name !== input.name || current.access !== input.access ||
        JSON.stringify(current.memberUids) !== JSON.stringify(input.memberUids)) {
      throw new HttpError(403, "Only the owner can change list settings");
    }
  }
  if ((current?.revision ?? 0) !== input.revision) throw new HttpError(409, "Refresh /v1/sync before retrying");
  // Older owner-only lists can still sync item edits until their owner picks recipients.
  if (input.access === "Shared" && !input.memberUids.length &&
      (current?.access !== "Shared" || current.memberUids.length)) {
    throw new HttpError(422, "Select at least one other member for a shared list");
  }
  await validateMembers(db, owner, input);
  const settings = { name: input.name, access: input.access, revision: input.revision + 1 };
  if (current) {
    await db.updateTable("lists").set(settings).where("id", "=", listId).execute();
  } else {
    const created = await db.insertInto("lists").values({ id: listId, owner_id: uid, ...settings })
      .onConflict(c => c.column("id").doNothing()).returning("id").executeTakeFirst();
    if (!created) throw new HttpError(409, "List ID already in use");
  }
  if (uid === owner && !current?.is_shopping) {
    await db.deleteFrom("list_members").where("list_id", "=", listId).execute();
    if (input.memberUids.length) {
      await db.insertInto("list_members")
        .values(input.memberUids.map(user_id => ({ user_id, list_id: listId }))).execute();
    }
  }
  await saveItems(db, listId, input.items);
  return { id: listId, revision: settings.revision };
}

export function writeList(db: Db, uid: string, listId: string, input: List) {
  return db.transaction().execute(tx => saveList(tx, uid, listId, input));
}

export async function deleteList(db: Db, uid: string, listId: string, revision: number) {
  await db.transaction().execute(async tx => {
    const current = await tx.selectFrom("lists").select(["revision", "is_shopping"])
      .where("id", "=", listId).where("owner_id", "=", uid).forUpdate().executeTakeFirst();
    if (!current) throw new HttpError(404, "List not found");
    if (current.is_shopping) throw new HttpError(403, "The family Shopping list cannot be deleted");
    if (current.revision !== revision) throw new HttpError(409, "Refresh /v1/sync before retrying");
    await tx.deleteFrom("lists").where("id", "=", listId).execute();
  });
}

export const listRoutes: Routes = async (app, { db }) => {
  const params = z.object({ id });
  app.put("/lists/:id", { schema: { params, body: list } }, async ({ user, params, body }, reply) => {
    const result = await writeList(db, user.uid, params.id, body);
    return reply.code(body.revision === 0 ? 201 : 200).send(result);
  });
  app.delete("/lists/:id", { schema: { params } }, async ({ user, params, headers }, reply) => {
    const revision = headers["if-match"]?.match(/^"(\d+)"$/);
    if (!revision) throw new HttpError(428, "Send the list revision in If-Match");
    await deleteList(db, user.uid, params.id, Number(revision[1]));
    return reply.code(204).send();
  });
};
