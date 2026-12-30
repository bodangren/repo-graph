import { logger } from "@s2/lib";

export function callShadowedObject(logger: { warn(text: string): void }): void {
  logger.warn("x");
}

export function callOtherMember(holder: { logger: typeof logger }): void {
  holder.logger.warn("x");
}
