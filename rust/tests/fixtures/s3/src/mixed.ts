import { eq } from "drizzle-orm";

export function mixed(): void {
  eq(1, 2);
  mystery();
}
