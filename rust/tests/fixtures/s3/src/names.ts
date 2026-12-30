import { format, parse } from "date-fns";
import { format as pretty } from "string-kit";
import * as zed from "zod";

export function object(): void {}

export function parseAll(): void {}

export function useNames(): void {
  format();
  pretty();
  parse();
  zed.object({});
}
