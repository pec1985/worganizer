import { sql } from "kysely";
import { connect, type Db } from "./db";

export async function migrate(db: Db) {
  const folder = import.meta.dir + "/migrations";
  const files = Array.from(new Bun.Glob("*.sql").scanSync(folder)).sort();
  await db.transaction().execute(async tx => {
    await sql`SELECT pg_advisory_xact_lock(781293)`.execute(tx);
    await tx.schema.createTable("schema_migrations").ifNotExists()
      .addColumn("name", "text", c => c.primaryKey())
      .addColumn("applied_at", "timestamptz", c => c.notNull().defaultTo(sql`now()`))
      .execute();
    const applied = await tx.selectFrom("schema_migrations").select("name").execute();
    for (const name of files) {
      if (applied.some(row => row.name === name)) continue;
      const source = await Bun.file(folder + "/" + name).text();
      await sql.raw(source).execute(tx);
      await tx.insertInto("schema_migrations").values({ name }).execute();
      console.log("Applied", name);
    }
  });
}

if (import.meta.main) {
  const db = connect();
  try {
    await migrate(db);
  } finally {
    await db.destroy();
  }
}
