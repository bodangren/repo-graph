export async function picked(): Promise<void> {
  const { nanoid } = await import("nanoid");
  nanoid();
}

export async function whole(): Promise<void> {
  const ids = await import("nanoid");
  ids.customAlphabet();
}
