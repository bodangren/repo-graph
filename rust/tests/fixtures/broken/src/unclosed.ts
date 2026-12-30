import { add } from "./valid";

export function total(values: number[]): number {
  return values.reduce((sum, value) => add(sum, value), 0);

export function count(values: number[]): number {
  return values.length;
}
