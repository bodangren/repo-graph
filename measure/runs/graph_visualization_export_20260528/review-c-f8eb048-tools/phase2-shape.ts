// Review C scratch: a Phase 2 handler written as an API user would write it.
// Run: tsc -p review-c-f8eb048-tools/tsconfig.json  (strict, same options as the repo).
// Compile-time only. Nothing here runs.
import { Database } from "bun:sqlite";
import {
  ExitCode,
  type ExitCodeValue,
  type ExportDotCommandArgs,
  type ExportHtmlCommandArgs,
  type ExportSelectOptions,
  type ParsedArgs,
} from "../../../../graphing-tools/contract";
import { selectExportGraph } from "../../../../graphing-tools/export-filter";

// 1. The parsed args pass straight into the engine: no field-by-field copy.
export function handle(args: ExportDotCommandArgs | ExportHtmlCommandArgs, db: Database): ExitCodeValue {
  const selection = selectExportGraph(db, args);
  // 2. The union is exhaustive: no default branch and the return type still holds.
  switch (selection.kind) {
    case "ok":
      void selection.notes.length;
      void selection.graph.nodes[0]?.file_path;
      return ExitCode.Success;
    case "none":
      void selection.query.length;
      return ExitCode.NotFound;
    case "ambiguous":
      void selection.candidates[0]?.filePath;
      return ExitCode.Ambiguous;
  }
}

// 3. The intersection hints keep every export field usable (no `never` leak).
type DotArgs = Extract<ParsedArgs, { subcommand: "export-dot" }>["args"];
type HtmlArgs = Extract<ParsedArgs, { subcommand: "export-html" }>["args"];
declare const dot: DotArgs;
declare const html: HtmlArgs;
export const checks = {
  dbPath: [dot.dbPath, html.dbPath] satisfies [string, string],
  output: [dot.output, html.output] satisfies [string | undefined, string | undefined],
  packages: [dot.packages, html.packages] satisfies [string[], string[]],
  nodeTypes: [dot.nodeTypes, html.nodeTypes] satisfies [string[], string[]],
  edgeTypes: [dot.edgeTypes, html.edgeTypes] satisfies [string[], string[]],
  from: [dot.from, html.from] satisfies [string | undefined, string | undefined],
  depth: [dot.depth, html.depth] satisfies [number | undefined, number | undefined],
  title: html.title satisfies string | undefined,
};

// 4. An options literal with every field absent is valid (all optional).
export const empty: ExportSelectOptions = {};

// 5. Prior verbs keep their shapes.
type DiffArgs = Extract<ParsedArgs, { subcommand: "diff" }>["args"];
declare const diff: DiffArgs;
export const diffChecks = [diff.dbPath, diff.depth, diff.strict] satisfies [string, number | undefined, boolean];
