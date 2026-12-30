import { join } from "node:path";
import { join as joinBare } from "path";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { spec } from "node:test/reporters";
import { isSea } from "node:sea";
import { backup } from "node:sqlite";
import { go } from "@vendor/kit/extra";

export function prefixed(): void {
  join("a", "b");
}

export function bare(): void {
  joinBare("a", "b");
}

export function subpathOfBuiltin(): void {
  readFile("a");
}

export function keptPrefix(): void {
  test("a");
  spec();
  isSea();
  backup();
}

export function scoped(): void {
  go();
}
