import { fromA, fromB } from "@s2/lib";

export function callCycle(): string {
  return fromA() + fromB();
}
