import { getAuth } from "firebase-admin/auth";
import { ensureUser } from "./api";
import { connect } from "./db";
import { migrate } from "./migrate";

const accounts = ["Alpha", "Bravo"].map(displayName => {
  const uid = displayName.toLowerCase();
  return { uid, displayName, email: uid + "@example.test" };
});

export function configureLocalAuth() {
  if (process.env.NODE_ENV === "production") throw new Error("Local accounts are for development only");
  process.env.FIREBASE_AUTH_EMULATOR_HOST = "127.0.0.1:9099";
  process.env.FAMILY_EMAILS = accounts.map(account => account.email).join(",");
  process.env.FCM_ENABLED = "false";
}

export async function localDatabase() {
  const auth = getAuth();
  const users = await auth.getUsers(accounts.map(({ uid }) => ({ uid })));
  const missing = accounts.filter(account => !users.users.some(user => user.uid === account.uid));
  if (missing.length) {
    const result = await auth.importUsers(missing.map(account => ({
      ...account, emailVerified: true, providerData: [{ ...account, providerId: "google.com" }],
    })));
    if (result.failureCount) throw new Error("Could not create local Google accounts");
  }
  const pool = connect();
  try {
    await pool.schema.createSchema("local").ifNotExists().execute();
  } finally {
    await pool.destroy();
  }
  const db = connect("local");
  await migrate(db);
  for (const { uid, email } of accounts) await ensureUser(db, { uid, email });
  return db;
}
