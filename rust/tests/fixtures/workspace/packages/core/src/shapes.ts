export interface Shape {
  sides: number;
}

export type Size = "small" | "large";

export class Box implements Shape {
  sides = 4;
}

export function countSides(shape: Shape): number {
  return shape.sides;
}
