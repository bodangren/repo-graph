import { mailer } from "./mail-service";

export function callInstance(): void {
  mailer.send("a");
  mailer.flush();
}
