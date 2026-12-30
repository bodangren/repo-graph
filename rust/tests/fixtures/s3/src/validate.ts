import { z } from "zod";
import * as zed from "zod";

export function fromNamed(): void {
  z.object({});
}

export function deep(): void {
  z.coerce.number();
}

export function fromNamespace(): void {
  zed.object({});
}

export function namespaceDeep(): void {
  zed.coerce.number();
}

export function namespaceItself(): void {
  zed();
}

export function optional(): void {
  z?.object({});
}

export function asserted(): void {
  z!.object({});
}
