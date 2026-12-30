import { logger } from "@s2/lib";

export function callLogger(): void {
  logger.warn("late");
  logger.info("ok");
}
