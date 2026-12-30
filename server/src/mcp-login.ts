import { mkdir, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { organizerClient, sessionPath, sessionSchema } from "./mcp-client";
import { googleSignInPage } from "./google-sign-in";

const config = z.object({
  apiKey: z.string().min(1),
  projectId: z.string().min(1),
  authDomain: z.string().min(1),
}).parse({
  apiKey: process.env.WORGANIZER_FIREBASE_API_KEY,
  projectId: process.env.FIREBASE_PROJECT_ID,
  authDomain: process.env.WORGANIZER_FIREBASE_AUTH_DOMAIN ?? process.env.FIREBASE_PROJECT_ID + ".firebaseapp.com",
});
const apiUrl = process.env.WORGANIZER_API_URL;
if (!apiUrl) throw new Error("Set WORGANIZER_API_URL to the Worganizer API address.");
const path = "/" + crypto.randomUUID();
const page = googleSignInPage(config);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  development: false,
  maxRequestBodySize: 16384,
  async fetch(request, server) {
    const url = new URL(request.url);
    if (url.pathname !== path || request.headers.get("host") !== "127.0.0.1:" + server.port) {
      return new Response(null, { status: 404 });
    }
    if (request.method === "GET") {
      return new Response(page, { headers: {
        "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY",
      } });
    }
    if (request.method !== "POST" || request.headers.get("origin") !== url.origin ||
        request.headers.get("content-type") !== "application/json") {
      return new Response(null, { status: 403 });
    }
    try {
      const { refreshToken } = z.object({ refreshToken: z.string() }).parse(await request.json());
      const session = sessionSchema.parse({
        WORGANIZER_API_URL: apiUrl,
        WORGANIZER_FIREBASE_API_KEY: config.apiKey,
        WORGANIZER_REFRESH_TOKEN: refreshToken,
      });
      await organizerClient(session).sync();
      await mkdir(dirname(sessionPath), { recursive: true, mode: 0o700 });
      const temporary = sessionPath + "." + crypto.randomUUID();
      await writeFile(temporary, JSON.stringify(session), { mode: 0o600, flag: "wx" });
      await rename(temporary, sessionPath);
      clearTimeout(timeout);
      void server.stop();
      console.log("Signed in. Restart your MCP client to use this account.");
      return new Response("Signed in. You can close this tab.");
    } catch {
      return new Response("Could not save the session. Check your family account, API address and local file permissions.", { status: 400 });
    }
  },
});
const timeout = setTimeout(() => server.stop(true), 5 * 60 * 1000);
console.log("Open this address in your browser within five minutes\n" + server.url.origin + path);
