import { eq, sql } from "drizzle-orm";
import router from "next/router";

export function requested(): void {
  fetch("/api/pets");
}

export function pushed(): void {
  router.push("/pets");
}

export function localRouter(): void {
  const router = makeRouter();
  router.push("/toys");
}

export function localEq(eq: any, users: { id: number }): void {
  eq(users.id, "open");
}

export function localSql(sql: any): void {
  sql`select 2`;
}
