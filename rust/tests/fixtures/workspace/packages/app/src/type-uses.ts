import { Box, type Size } from "@acme/core";
import type { Shape } from "@acme/core";
import type { Outline } from "./outline";

export interface Panel {
  shape: Shape;
  sizes: Size[];
}

export type Layout = { panels: Panel[] } | Outline;

export function measure(shape: Shape, size: Size): Outline {
  const current: Panel = { shape, sizes: [size] };
  const seen = new Map<Size, Box>();
  seen.set(size, new Box());
  return current.shape;
}
