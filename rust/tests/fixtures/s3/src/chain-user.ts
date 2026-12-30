import { direct } from "./chain";

export function indirect(): string {
  return direct();
}
