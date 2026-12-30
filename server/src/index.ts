import { getMessaging } from "firebase-admin/messaging";
import { api } from "./api";
import { firebaseAuth } from "./auth";
import { connect } from "./db";
import { sendReminders } from "./reminders";
import { changeNotifier } from "./changes";
import { rollover } from "./week";
import { configureLocalAuth, localDatabase } from "./local";
import { oauthConfig, registerMcp } from "./mcp-oauth";

const local = process.argv.includes("--local");
if (local) configureLocalAuth();
const authenticate = firebaseAuth();
const db = local ? await localDatabase() : connect();
const messaging = process.env.FCM_ENABLED === "true" ? getMessaging() : null;
if (messaging && process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error("Disable live FCM when using the Auth emulator");
}
await rollover(db);
const notify = messaging ? changeNotifier(db, message => messaging.send(message)) : undefined;
const server = api(db, authenticate, notify);
const oauth = oauthConfig(process.env);
if (oauth) registerMcp(server, db, authenticate, oauth, notify);
const address = await server.listen({
  host: local ? "127.0.0.1" : process.env.HOST ?? "127.0.0.1",
  port: local ? 3101 : Number(process.env.PORT ?? 3100),
});
console.log("Worganizer API", address);

async function tick() {
  try {
    await rollover(db);
    if (messaging) await sendReminders(db, message => messaging.send(message));
  } catch (error) {
    console.error("Scheduled work failed", error);
  } finally {
    setTimeout(tick, 15000);
  }
}
void tick();
