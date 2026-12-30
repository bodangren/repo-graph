import { greetGuest } from "./profile";

/** Summaries of guest profiles. */
export class ProfileService {
  /** Build the summary of one guest. */
  summary(name: string): string {
    return greetGuest(name, "Guest");
  }

  /** Load the summaries of all guests. */
  load(names: string[]): string[] {
    return names.map((name) => this.summary(name));
  }
}
