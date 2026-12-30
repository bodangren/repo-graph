import { Mailer } from "./mailer";

export function callUnknownMethod(): void {
  const own = new Mailer();
  own.flush();
}
