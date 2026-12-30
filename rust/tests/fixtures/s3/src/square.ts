import type { Shape } from "./shape";

export class Square implements Shape {
  area(): number {
    return 1;
  }
}

export function maker(): void {
  Shape();
}
