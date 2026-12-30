export async function callDynamicDestruct(): Promise<string> {
  const { greet } = await import("@s2/lib");
  return greet("hi");
}
