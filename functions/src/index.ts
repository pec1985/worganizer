import { defineSecret, defineString } from "firebase-functions/params";
import {
  beforeUserCreated, beforeUserSignedIn, HttpsError, type AuthBlockingEvent,
} from "firebase-functions/v2/identity";
import { Kysely, PostgresDialect } from "kysely";
import { Pool } from "pg";

const familyEmails = defineString("FAMILY_EMAILS");
const databaseUrl = defineSecret("DATABASE_URL");

interface Database {
  users: { uid: string; email: string };
}

let db: Kysely<Database> | undefined;

function database() {
  const connectionString = databaseUrl.value();
  if (!connectionString) throw new Error("Missing database connection");
  return db ??= new Kysely<Database>({
    dialect: new PostgresDialect({
      pool: new Pool({
        connectionString,
        max: 2,
        connectionTimeoutMillis: 2000,
        statement_timeout: 3000,
      }),
    }),
  });
}

function authorize(event: AuthBlockingEvent) {
  const user = event.data;
  const email = user?.email?.trim().toLowerCase();
  const provider = event.credential?.providerId ?? event.additionalUserInfo?.providerId;
  const allowed = familyEmails.value().split(",").map(value => value.trim().toLowerCase());
  if (!user?.uid || !user.emailVerified || !email || provider !== "google.com" || !allowed.includes(email)) {
    throw new HttpsError("permission-denied", "This app is restricted to invited Google accounts.");
  }
  return { uid: user.uid, email };
}

export const checkFamilySignup = beforeUserCreated(event => {
  authorize(event);
});

export const signInFamily = beforeUserSignedIn({ secrets: [databaseUrl], maxInstances: 2 }, async event => {
  const user = authorize(event);
  try {
    await database().insertInto("users").values(user)
      .onConflict(c => c.column("uid").doUpdateSet({ email: user.email }).where("users.email", "!=", user.email))
      .execute();
  } catch {
    throw new HttpsError("unavailable", "Could not set up your account. Please try again.");
  }
});
