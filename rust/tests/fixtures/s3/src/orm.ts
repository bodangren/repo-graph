import { eq, sql } from "drizzle-orm";
import { eq as same } from "drizzle-orm";
import { eq as pgEq } from "drizzle-orm/pg-core";

export function named(): void {
  eq(1, 2);
}

export function aliased(): void {
  same(1, 2);
}

export function subpath(): void {
  pgEq(1, 2);
}

export function columns(users: { id: number }, wanted: number): void {
  eq(users.id, wanted);
}

export function raw(): void {
  sql`select 1`;
}
