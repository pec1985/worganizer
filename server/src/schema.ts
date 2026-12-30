import { z } from "zod";

export const uid = z.string().min(1).max(128);
export const fid = z.string().regex(/^[A-Za-z0-9_-]{22}$/);
export const id = z.uuid().transform(value => value.toLowerCase());
export const days = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday", "Backlog"] as const;
export const revision = z.int().min(0).max(2147483647);
export const assignmentColor = z.enum(["default", "blue", "green", "orange", "pink", "purple", "red", "teal", "yellow"]);
const members = z.array(uid).max(100).transform(ids => [...new Set(ids)].sort());
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const item = z.object({
  id,
  title: z.string().max(1000).refine(value => value.trim().length > 0),
  completed: z.boolean(),
  position: z.int().min(0).max(1000000),
  assignedTo: uid.nullable().default(null),
});

function unique(items: { id: string }[]) {
  return new Set(items.map(item => item.id)).size === items.length;
}

export const week = z.object({
  revision,
  items: z.array(item.extend({
    day: z.enum(days),
    createdBy: uid.optional(),
    remindAt: z.iso.datetime({ offset: true }).nullable().default(null),
  }).strict()).max(2000).refine(unique, "Duplicate item ID"),
}).strict();

export const schedule = z.object({
  revision,
  timeZone: z.string().min(1).max(80),
  sundayAt: clock,
  mondayAt: clock,
}).strict();

export const list = z.object({
  revision,
  name: z.string().trim().min(1).max(100),
  access: z.enum(["Private", "Shared"]),
  // Accepted for older clients. Shared access always includes the whole family.
  memberUids: members.default([]),
  items: z.array(item.strict()).max(2000).refine(unique, "Duplicate item ID"),
}).strict();

export type Week = z.infer<typeof week>;
export type Schedule = z.infer<typeof schedule>;
export type List = z.infer<typeof list>;
