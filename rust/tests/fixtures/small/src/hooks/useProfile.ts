import { buildProfile } from "../profile";

export function useProfile(name: string) {
  return buildProfile(name, "Guest");
}
