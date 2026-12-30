import { defineTable } from "convex/server";
import { v } from "convex/values";
import { z } from "zod";

export const profileSchema = z.object({
  name: z.string(),
  role: z.string(),
});

export const teamSchema = z.object({
  lead: profileSchema,
  size: z.number(),
});

export const teams = defineTable({
  title: v.string(),
  ownerId: v.id("profiles"),
});

export function parseTeam(input: unknown) {
  return teamSchema.parse(input);
}
