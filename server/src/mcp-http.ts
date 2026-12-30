import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import type { FastifyRequest } from "fastify";
import { setColor, sync } from "./api";
import type { Db } from "./db";
import { deleteList, writeList } from "./lists";
import { createMcp } from "./mcp";
import { snapshot } from "./mcp-client";
import { writeSchedule, writeWeek } from "./week";
import type { NotifyChange } from "./changes";

export async function handleMcp(db: Db, uid: string, request: FastifyRequest, resource: string, notify?: NotifyChange) {
  const server = createMcp({
    sync: async () => {
      const data = await sync(db, uid, notify);
      const { week } = data;
      return snapshot.parse({
        ...data,
        week: {
          ...week, nextRollover: week.nextRollover.toISOString(),
          items: week.items.map(row => ({ ...row, remindAt: row.remindAt?.toISOString() ?? null })),
        },
      });
    },
    writeWeek: input => writeWeek(db, uid, input, notify),
    writeSchedule: input => writeSchedule(db, input, notify),
    writeList: (id, input) => writeList(db, uid, id, input, notify),
    deleteList: (id, revision) => deleteList(db, uid, id, revision, notify),
    setColor: color => setColor(db, uid, color, notify),
  });
  const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
  await server.connect(transport);
  try {
    const headers = new Headers();
    for (const name of ["accept", "content-type", "mcp-protocol-version"]) {
      const value = request.headers[name];
      if (typeof value === "string") headers.set(name, value);
    }
    return await transport.handleRequest(new Request(resource, { method: "POST", headers }), {
      parsedBody: request.body,
    });
  } finally {
    await server.close();
  }
}
