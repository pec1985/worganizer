import { cert, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { HttpError } from "./errors";

export type User = { uid: string; email: string };

export function familyAllowed(email: string) {
  const family = (process.env.FAMILY_EMAILS ?? "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean);
  return family.includes(email) || Boolean(process.env.FIREBASE_AUTH_EMULATOR_HOST && !family.length);
}

function serviceAccount(projectId: string) {
  const json = process.env.FIREBASE_PRIVATE_KEY;
  if (!json) return undefined;
  let account;
  try {
    account = JSON.parse(json);
  } catch {
    throw new Error("FIREBASE_PRIVATE_KEY must contain service-account JSON");
  }
  if (account?.type !== "service_account" || !account.client_email || !account.private_key) {
    throw new Error("FIREBASE_PRIVATE_KEY is missing service-account fields");
  }
  if (account.project_id !== projectId) {
    throw new Error("Service account project does not match FIREBASE_PROJECT_ID");
  }
  return cert({ projectId, clientEmail: account.client_email, privateKey: account.private_key });
}

export function firebaseAuth() {
  const projectId = process.env.FIREBASE_PROJECT_ID;
  const emulator = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  if (!projectId) throw new Error("Set FIREBASE_PROJECT_ID");
  if (emulator && process.env.NODE_ENV === "production") throw new Error("Disable the Auth emulator in production");
  const credential = emulator ? undefined : serviceAccount(projectId);
  const auth = getAuth(initializeApp(credential ? { projectId, credential } : { projectId }));
  return async (authorization?: string): Promise<User> => {
    const bearer = authorization?.match(/^Bearer (\S+)$/i);
    if (!bearer) throw new HttpError(401, "Firebase ID token required");
    const token = await auth.verifyIdToken(bearer[1]!).catch(() => null);
    if (!token) throw new HttpError(401, "Invalid Firebase ID token");
    const email = token.email?.toLowerCase();
    if (!email || !token.email_verified || token.firebase.sign_in_provider !== "google.com" ||
        !familyAllowed(email)) {
      throw new HttpError(403, "A permitted Google family account is required");
    }
    return { uid: token.uid, email };
  };
}
