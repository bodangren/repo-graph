/**
 * Review A r2 — mutation preload for the Phase 1 action modules.
 *
 * Role artifact under measure/runs/. It loads the shipped module in memory,
 * applies one named mutation, and serves the mutated source to the real test
 * file through a Bun plugin. No file in the repository changes.
 *
 * Usage: MUTATION=<id> bun test --preload <this file> <test file>
 */

import { plugin } from "bun";

const REPORT_PATH = "/home/daniebo/.cache/repo-graph-scratch/review-a-5371133/tree/graphing-tools/action-report.ts";
const INPUTS_PATH = "/home/daniebo/.cache/repo-graph-scratch/review-a-5371133/tree/graphing-tools/action-inputs.ts";

interface Mutation {
  id: string;
  label: string;
  file: "report" | "inputs";
  from: string;
  to: string;
}

/** One edit per mutation id. Every `from` appears exactly once in the shipped source. */
const MUTATIONS: Mutation[] = [
  {
    id: "MU45",
    label: "print warnings raw",
    file: "report",
    from: "  return `- ${neutralise(warning, { codeSpan: hasPathOrUrl })}`;",
    to: "  return `- ${warning}`;",
  },
  {
    id: "MU46",
    label: "leave a lone CR and the C0/C1 controls raw",
    file: "report",
    from:
      '  return value.replace(/[\\u0000-\\u001f\\u007f-\\u009f]/g, (character) =>\n    `\\\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`\n  );',
    to: "  return value;",
  },
  {
    id: "MU47",
    label: "drop the blank line after the summary",
    file: "report",
    from: 'const DETAILS_PREFIX = "\\n\\n<details>\\n<summary>Full diff</summary>\\n\\n";',
    to: 'const DETAILS_PREFIX = "\\n\\n<details>\\n<summary>Full diff</summary>\\n";',
  },
  {
    id: "MU47b",
    label: "drop the header row and the delimiter row",
    file: "report",
    from: 'const DETAILS_HEADER = ["| File | Status | Nodes | Edges |", "|------|--------|-------|-------|"];',
    to: "const DETAILS_HEADER: string[] = [];",
  },
  {
    id: "MU48",
    label: "render the unknown metric rows as 0",
    file: "report",
    from: '  const metric = (count: number): string => (countsUnknown ? "n/a" : String(count));',
    to: "  const metric = (count: number): string => String(count);",
  },
  {
    id: "MU48b",
    label: "render the unknown outputs as 0",
    file: "report",
    from: '  if (hasOnlyUnknownCounts(report)) return { nodesChanged: "unknown", edgesChanged: "unknown" };',
    to: '  if (hasOnlyUnknownCounts(report)) return { nodesChanged: "0", edgesChanged: "0" };',
  },
  {
    id: "MU49",
    label: "skip the affected-list dedup",
    file: "report",
    from:
      "  const groups = { source: new Set<string>(), test: new Set<string>() };\n" +
      "  for (const entry of report.blastRadius ?? []) {\n" +
      "    for (const dependent of entry.dependents) {\n" +
      '      const path = dependent.path.replace(/\\\\/g, "/").replace(/^\\.\\//, "");\n' +
      '      if (dependent.group === "source") groups.source.add(path);\n' +
      '      else if (dependent.group === "test" && !groups.source.has(path)) groups.test.add(path);\n' +
      "    }\n" +
      "  }\n" +
      "  for (const path of groups.source) groups.test.delete(path);\n" +
      "  return [...groups.source, ...groups.test];",
    to:
      "  const groups = { source: [] as string[], test: [] as string[] };\n" +
      "  for (const entry of report.blastRadius ?? []) {\n" +
      "    for (const dependent of entry.dependents) {\n" +
      '      const path = dependent.path.replace(/\\\\/g, "/").replace(/^\\.\\//, "");\n' +
      '      if (dependent.group === "source") groups.source.push(path);\n' +
      '      else if (dependent.group === "test") groups.test.push(path);\n' +
      "    }\n" +
      "  }\n" +
      "  return [...groups.source, ...groups.test];",
  },
  {
    id: "MU50",
    label: "change <= to < at the complete-length check",
    file: "report",
    from: "  if (complete.length <= maxLength) return complete;",
    to: "  if (complete.length < maxLength) return complete;",
  },
  {
    id: "M19",
    label: "change <= to < at the exact 60000 boundary (same edit as MU50)",
    file: "report",
    from: "  if (complete.length <= maxLength) return complete;",
    to: "  if (complete.length < maxLength) return complete;",
  },
  {
    id: "MU51",
    label: "use the full maxLength as the row budget",
    file: "report",
    from:
      "  const fits = (candidateAffected: string[], candidateRows: string[]): boolean =>\n" +
      "    assembleBody(header, candidateAffected, candidateRows, notice).length <= maxLength;",
    to:
      "  const fits = (candidateAffected: string[], candidateRows: string[]): boolean =>\n" +
      '    candidateRows.join("\\n").length <= maxLength;',
  },
  {
    id: "M13",
    label: "reserve no room for the notice, so the row budget is the full maxLength",
    file: "report",
    from:
      "  const fits = (candidateAffected: string[], candidateRows: string[]): boolean =>\n" +
      "    assembleBody(header, candidateAffected, candidateRows, notice).length <= maxLength;",
    to:
      "  const fits = (candidateAffected: string[], candidateRows: string[]): boolean =>\n" +
      "    assembleBody(header, candidateAffected, candidateRows).length <= maxLength;",
  },
  {
    id: "MU52",
    label: "use a single-backtick delimiter for every path",
    file: "report",
    from: '    const delimiter = "`".repeat(longestBacktickRun(normalized) + 1);',
    to: '    const delimiter = "`";',
  },
  {
    id: "MU1",
    label: "read a null count as zero (the all-unknown check never fires)",
    file: "report",
    from: "  return report.files.length > 0 && report.files.every(hasUnknownCounts);",
    to: "  return false;",
  },
  {
    id: "MU2",
    label: "drop the warnings from the details block",
    file: "report",
    from: "  const rows = [...DETAILS_HEADER, ...fileRows, ...warningRows];",
    to: "  const rows = [...DETAILS_HEADER, ...fileRows];",
  },
  {
    id: "MU2b",
    label: "show a test dependent as source",
    file: "report",
    from:
      '      if (dependent.group === "source") groups.source.add(path);\n' +
      '      else if (dependent.group === "test" && !groups.source.has(path)) groups.test.add(path);',
    to:
      '      if (dependent.group === "test") groups.source.add(path);\n' +
      '      else if (dependent.group === "source" && !groups.source.has(path)) groups.test.add(path);',
  },
  {
    id: "MU3",
    label: "put the heading before the marker",
    file: "report",
    from: "  const lines = [\n    MARKER,\n    REPORT_HEADING,",
    to: "  const lines = [\n    REPORT_HEADING,\n    MARKER,",
  },
  {
    id: "MU4",
    label: "skip the cap",
    file: "report",
    from: "  if (complete.length <= maxLength) return complete;\n  return truncatedBody(",
    to: "  return complete;\n  return truncatedBody(",
  },
  {
    id: "MU9",
    label: "leave the pipe unescaped",
    file: "report",
    from: '    const content = options.tableCell ? padded.replace(/\\|/g, "\\\\|") : padded;',
    to: "    const content = padded;",
  },
  {
    id: "MU11",
    label: "show the raw backslash path",
    file: "report",
    from: '  const normalized = escapeControls(value.replace(/\\\\/g, "/").replace(/^\\.\\//, ""));',
    to: '  const normalized = escapeControls(value.replace(/^\\.\\//, ""));',
  },
  {
    id: "MU12",
    label: "add a timestamp to the body",
    file: "report",
    from: "  const rows = [...DETAILS_HEADER, ...fileRows, ...warningRows];",
    to: "  const rows = [...DETAILS_HEADER, ...fileRows, ...warningRows, `<!-- ${Date.now()} -->`];",
  },
  {
    id: "MU5",
    label: "let the single star match a slash",
    file: "inputs",
    from: '          previous[index] || (character !== "/" && current[index - 1]) ? 1 : 0;',
    to: "          previous[index] || current[index - 1] ? 1 : 0;",
  },
  {
    id: "MU6",
    label: "read INPUT_BASE_REF instead of the hyphenated key",
    file: "inputs",
    from: '  const baseRef = env[INPUT_KEYS.baseRef] || env.GITHUB_BASE_REF || "";',
    to: '  const baseRef = env["INPUT_BASE_REF"] || env.GITHUB_BASE_REF || "";',
  },
  {
    id: "MU7",
    label: "split the critical paths on commas only",
    file: "inputs",
    from: "    .split(/[,\\n]/)",
    to: '    .split(",")',
  },
  {
    id: "MU8",
    label: "default commentOnPr false and skip the boolean validation",
    file: "inputs",
    from: '    commentOnPr: parseBoolean(env[INPUT_KEYS.commentOnPr], true, "comment-on-pr"),',
    to: '    commentOnPr: env[INPUT_KEYS.commentOnPr] === "true",',
  },
  {
    id: "MU10",
    label: "skip the backslash normalization before the match",
    file: "inputs",
    from: '  return path.replace(/\\\\/g, "/").replace(/^\\.\\//, "");',
    to: '  return path.replace(/^\\.\\//, "");',
  },
  {
    id: "CONTROL-STAR-SEED",
    label: "seed the star token at position zero (the one-line fix for the leading-star defect)",
    file: "inputs",
    from: '    if (token.kind === "globstar" || token.kind === "globstar-directory") current[0] = previous[0];',
    to: '    if (token.kind === "globstar" || token.kind === "globstar-directory" || token.kind === "star") current[0] = previous[0];',
  },
  {
    id: "MU5-STAR-SEED",
    label: "let the single star match a slash AND seed the star token at position zero",
    file: "inputs",
    from: '    if (token.kind === "globstar" || token.kind === "globstar-directory") current[0] = previous[0];\n    let globstarDirectoryReachable = previous[0] === 1;',
    to: '    if (token.kind === "globstar" || token.kind === "globstar-directory" || token.kind === "star") current[0] = previous[0];\n    let globstarDirectoryReachable = previous[0] === 1;',
  },
];

const id = process.env["MUTATION"] ?? "";
const mutation = MUTATIONS.find((entry) => entry.id === id);
if (mutation === undefined) {
  throw new Error(`unknown MUTATION id: ${id}`);
}

const target = mutation.file === "report" ? REPORT_PATH : INPUTS_PATH;

plugin({
  name: "review-a-mutant",
  setup(build) {
    build.onResolve({ filter: /graphing-tools\/action-(report|inputs)\.ts$/ }, (args) => ({
      path: args.path,
      namespace: "review-a-mutant",
    }));
    build.onLoad({ filter: /.*/, namespace: "review-a-mutant" }, async (args) => {
      const source = await Bun.file(args.path).text();
      if (args.path !== target) return { contents: source, loader: "ts" };
      const occurrences = source.split(mutation.from).length - 1;
      if (occurrences !== 1) {
        throw new Error(`mutation ${mutation.id}: expected one anchor in ${args.path}, found ${occurrences}`);
      }
      const mutated = source.replace(mutation.from, mutation.to);
      if (mutation.id === "MU5-STAR-SEED") {
        const starAnchor = '          previous[index] || (character !== "/" && current[index - 1]) ? 1 : 0;';
        if (mutated.split(starAnchor).length - 1 !== 1) {
          throw new Error("mutation MU5-STAR-SEED: the star anchor is missing");
        }
        return {
          contents: mutated.replace(
            starAnchor,
            "          previous[index] || current[index - 1] ? 1 : 0;"
          ),
          loader: "ts",
        };
      }
      return { contents: mutated, loader: "ts" };
    });
  },
});

console.log(`review-a-mutant: ${mutation.id} (${mutation.label}) -> ${target}`);
