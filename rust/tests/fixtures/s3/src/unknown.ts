import { eq } from "drizzle-orm";
import { z } from "zod";
import { cn } from "@/lib/missing";
import { tilde } from "~/missing";
import { gone } from "./missing";
import { internal } from "#internal";

export function twice(): void {
  mystery();
  mystery();
}

export function again(): void {
  mystery();
}

export function parameter(eq: () => void): void {
  eq();
}

export function inner(): void {
  const z = make();
  z.object();
}

export function chained(): void {
  z.string().min(1);
}

export function aliases(): void {
  cn();
  tilde();
  gone();
  internal();
}

export function globals(): void {
  console.log("x");
}

export function required(): void {
  const { legacy } = require("legacy-kit");
  legacy();
  const all = require("legacy-kit");
  all.go();
}

export class Box extends Crate {
  save(): void {
    this.missing();
    super.lost();
  }
}
