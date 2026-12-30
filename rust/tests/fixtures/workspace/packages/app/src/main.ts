import { countSides, formatDate, formatTitle, fromB, logger } from "@acme/core";
import { paint } from "tiny-colors";
import start, { helper } from "./local";

export function main(): void {
  start();
  helper();
  logger.warn(formatTitle("title"));
  logger.info(formatDate(0));
  fromB();
  countSides({ sides: 3 });
  paint.red("done");
}
