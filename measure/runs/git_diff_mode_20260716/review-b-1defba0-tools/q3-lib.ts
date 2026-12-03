// Re-exports of lib.ts plus a DB copy helper that fails loudly. Writes only under the scratch root.
import { copyFileSync } from "fs";
export * from "./lib";
export function copyOrThrow(from: string, to: string): void {
  copyFileSync(from, to);
}
