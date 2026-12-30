import { utilFn } from "@s2/sub/util";
import { flagFn } from "@s2/sub/features/flag";

export function callSubpath(): string {
  return utilFn() + flagFn();
}
