import { greet } from "./reexport-lib";

export function callReexported(): string {
  return greet("hi");
}
