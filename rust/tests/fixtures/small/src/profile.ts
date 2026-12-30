import { formatName } from "./utils";
import type { UserProfile } from "./types";

/**
 * Build a profile from two name parts.
 *
 * @param first Given name.
 * @param last Family name.
 * @returns A guest profile.
 */
export function buildProfile(first: string, last: string): UserProfile {
  return { id: first, role: "guest", name: formatName(first, last) };
}

/**
 * Describe a profile in one line.
 *
 * @param person Profile to describe.
 */
export function describeProfile(profile: UserProfile): string {
  return `${profile.name} (${profile.role})`;
}

export function greetGuest(first: string, last: string): string {
  return describeProfile(buildProfile(first, last));
}

function unusedHelper(): void {}
