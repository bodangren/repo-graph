import { z, equals, server, join, starred } from "./vendor";

export function relayed(): void {
  z.string();
  equals(1, 2);
  server();
  join("a", "b");
}

export function throughStar(): void {
  starred();
}
