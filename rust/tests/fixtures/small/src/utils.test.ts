import { calculateSum, formatName } from "./utils";

export function testFormatName(): boolean {
  return formatName("Ada", "Byron") === "Ada Byron";
}

export function testCalculateSum(): boolean {
  return calculateSum(1, 2) === 3;
}
