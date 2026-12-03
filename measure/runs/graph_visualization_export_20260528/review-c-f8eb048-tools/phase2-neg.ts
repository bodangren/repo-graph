// Negative control: this file must FAIL to compile. It proves phase2-shape.ts checks real types.
import { type ExportDotCommandArgs, type ExportSelection } from "../../../../graphing-tools/contract";

declare const sel: ExportSelection;
declare const args: ExportDotCommandArgs;

// Error expected: "candidates" does not exist on the "ok" variant.
export const bad1 = sel.kind === "ok" ? sel.candidates : [];
// Error expected: depth is a number, not a string.
export const bad2: string | undefined = args.depth;
