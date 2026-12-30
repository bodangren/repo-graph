import { greet } from "@s2/lib";

export function localGreet(name: string): string {
  return name.toUpperCase();
}

// Same-name function exists in lib; this local function has a different name but
// we also test that a same-name local does not steal the import.
export function callLocalSameName(): string {
  return localGreet("x");
}

// Shadowed: parameter named greet shadows the import.
export function callShadowed(greet: (name: string) => string): string {
  return greet("x");
}

// Dynamic/computed member stays unresolved.
export function callDynamicMember(obj: { run(): void }): void {
  const key = "run" as const;
  (obj as any)[key]();
}
