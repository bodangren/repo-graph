export function loadUsers() {
  return fetch("/api/users");
}

export function loadUser(id: string) {
  return fetch(`/api/users/${id}`);
}

export function saveUser() {
  return fetch("/api/users", { method: "POST", body: "{}" });
}

export function loadMissing() {
  return fetch("/api/missing?page=1");
}

export function loadDynamic(url: string) {
  return fetch(url);
}
