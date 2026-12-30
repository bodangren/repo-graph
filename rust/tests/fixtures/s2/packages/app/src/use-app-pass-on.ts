import { hello } from "./pass-on-lib";

export function callPassed(): string {
  return hello("hi");
}
