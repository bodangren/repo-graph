export async function callDynamic(): Promise<string> {
  const mod = await import("@s2/lib");
  return mod.greet("hi");
}
