import { Kysely, PostgresDialect, type Generated } from "kysely";
import { Pool } from "pg";
import { HttpError } from "./errors";

type Item = {
  id: string;
  title: string;
  completed: boolean;
  position: number;
  assignee_id: string | null;
  created_at: Generated<Date>;
};

interface Database {
  mcp_clients: {
    id: string;
    redirect_uri: string;
    auth_method: string;
    secret_hash: string | null;
    created_at: Generated<Date>;
  };
  mcp_grants: {
    id: string;
    client_id: string;
    resource: string;
    state: string | null;
    challenge: string | null;
    uid: string | null;
    email: string | null;
    code_hash: string | null;
    access_hash: string | null;
    refresh_hash: string | null;
    access_expires_at: Date | null;
    expires_at: Date;
  };
  schema_migrations: { name: string; applied_at: Generated<Date> };
  users: { uid: string; email: string; assignment_color: string | null; created_at: Generated<Date> };
  family_week: {
    singleton: boolean;
    revision: number;
    time_zone: string;
    sunday_at: string;
    monday_at: string;
    next_rollover: Date;
  };
  week_items: Item & {
    created_by: string;
    day: string;
    archive_due: Date | null;
    archived_at: Date | null;
    remind_at: Date | null;
  };
  lists: {
    id: Generated<string>;
    owner_id: string;
    name: string;
    access: "Private" | "Shared";
    is_shopping: Generated<boolean>;
    revision: Generated<number>;
    created_at: Generated<Date>;
  };
  list_members: { list_id: string; user_id: string };
  list_items: Item & { list_id: string };
  devices: { fid: string; user_id: string; registered_at: Generated<Date>; reminders_enabled: Generated<boolean> };
  reminder_deliveries: {
    item_id: string;
    fid: string;
    remind_at: Date;
    attempts: number;
    retry_at: Date | null;
    sent_at: Date | null;
  };
}

export type Db = Kysely<Database>;

export async function validateAssignees(db: Db, items: { assignedTo: string | null }[]) {
  const assignees = [...new Set(items.flatMap(item => item.assignedTo ? [item.assignedTo] : []))];
  if (!assignees.length) return;
  const users = await db.selectFrom("users").select("uid").where("uid", "in", assignees).execute();
  if (users.length !== assignees.length) throw new HttpError(422, "Unknown assignee");
}

export function connect(schema = "public"): Db {
  const { DATABASE_URL, POSTGRES_PASSWORD } = process.env;
  if (!DATABASE_URL && !POSTGRES_PASSWORD) throw new Error("Set POSTGRES_PASSWORD in server/.env");
  const config = DATABASE_URL ? { connectionString: DATABASE_URL } : {
    host: "127.0.0.1", port: 55433, user: "worganizer", password: POSTGRES_PASSWORD, database: "worganizer",
  };
  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool: new Pool({ ...config, options: `-c search_path=${schema}` }) }),
  });
}
