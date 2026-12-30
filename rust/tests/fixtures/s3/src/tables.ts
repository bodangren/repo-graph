import { defineTable } from "convex/server";
import { v } from "convex/values";

export const pets = defineTable({
  owner: v.id("zebras"),
});
