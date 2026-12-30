import { Mailer } from "./mailer";

export function callMailer(): string {
  const own = new Mailer();
  return own.send("a");
}
