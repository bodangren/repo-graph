export function greet(name: string): string {
  return name + "!";
}

export function callOwnGreet(): string {
  return greet("x");
}
