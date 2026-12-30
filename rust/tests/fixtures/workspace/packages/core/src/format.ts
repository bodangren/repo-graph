export function formatTitle(title: string): string {
  return title.trim();
}

export default function formatDate(value: number): string {
  return new Date(value).toISOString();
}
