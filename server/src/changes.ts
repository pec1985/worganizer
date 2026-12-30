import type { FidMessage } from "firebase-admin/messaging";
import type { Db } from "./db";

export type NotifyChange = (privateOwner?: string) => void;

export function changeNotifier(db: Db, send: (message: FidMessage) => Promise<unknown>) {
  return async (privateOwner?: string) => {
    // Delivery runs after commit. A push failure must never turn a saved edit into a failed request.
    try {
      const devices = db.selectFrom("devices").select("fid");
      const recipients = privateOwner ? devices.where("user_id", "=", privateOwner) : devices;
      const rows = await recipients.execute();
      const results = await Promise.allSettled(rows.map(async ({ fid }) => send({
        fid,
        data: { type: "organizer-changed" },
        apns: {
          headers: {
            "apns-push-type": "background",
            "apns-priority": "5",
            "apns-collapse-id": "organizer-changed",
          },
          payload: { aps: { contentAvailable: true } },
        },
      })));
      for (const result of results) {
        if (result.status === "rejected") console.error("Change notification failed", result.reason?.code);
      }
    } catch {
      console.error("Could not load change notification recipients");
    }
  };
}
