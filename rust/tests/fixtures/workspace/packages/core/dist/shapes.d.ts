export interface Shape {
  sides: number;
}
export type Size = "small" | "large";
export declare class Box implements Shape {
  sides: number;
}
export declare function countSides(shape: Shape): number;
