import { useProfile } from "../hooks/useProfile";
import { Avatar } from "./Avatar";

export function ProfileCard({ name }: { name: string }) {
  const profile = useProfile(name);
  return (
    <section>
      <Avatar name={profile.name} />
    </section>
  );
}
