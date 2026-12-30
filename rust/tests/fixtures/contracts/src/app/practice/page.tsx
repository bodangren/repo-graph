import { loadUser, loadUsers, saveUser } from "../../client";

export const mode = "practice";

export default function PracticePage() {
  loadUsers();
  loadUser("1");
  saveUser();
  return <main />;
}
