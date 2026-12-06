/**
 * Review C re-review probe for the Phase 4 fix round (audited HEAD 17d257d).
 * Measures guide line and sentence lengths against the ASD-STE100 rules and
 * confirms the three repaired values sit inside code spans.
 * Run from the repo root: bun measure/runs/ci_cd_integration_20260528/review-c-probe-p4r2.ts
 */
import { readFileSync } from "fs";

const TEXT = readFileSync("docs/ci-cd.md", "utf8");
const LINES = TEXT.split("\n");
const BACKTICK = String.fromCharCode(96);

// 1. Lines still over 25 words.
const longLines: Array<[number, number, string]> = [];
for (const [index, line] of LINES.entries()) {
  const words = line.trim().split(/\s+/).filter(Boolean);
  if (words.length > 25) longLines.push([index + 1, words.length, line.slice(0, 90)]);
}
console.log("PROBE1 lines over 25 words:", longLines.length);
for (const row of longLines) console.log("  line", row[0], row[1], "words:", JSON.stringify(row[2]));

// 2. Sentences still over 25 words (code spans read as one token).
const prose = LINES.join(" ").replace(new RegExp(BACKTICK + "[^" + BACKTICK + "]*" + BACKTICK, "g"), "CODE");
const sentences = prose.split(/(?<=[.!?])\s+/);
const longSentences = sentences.filter((s) => s.trim().split(/\s+/).filter(Boolean).length > 25);
console.log("PROBE2 sentences over 25 words:", longSentences.length);
for (const s of longSentences) console.log("  ", JSON.stringify(s.slice(0, 140)));

// 3. Semicolons left in prose lines.
const semis = LINES.map((line, i) => [i + 1, line] as [number, string]).filter(([, l]) => l.includes(";"));
console.log("PROBE3 lines with a semicolon:", semis.length);
for (const [i, l] of semis) console.log("  line", i, JSON.stringify(l.slice(0, 110)));

// 4. The three repaired values sit inside code spans.
for (const label of ["Action reference", "Cache key", "Marker"]) {
  const line = LINES.find((l) => l.trim().startsWith(`${label}:`)) ?? "";
  const value = line.slice(line.indexOf(":") + 1).trim();
  console.log("PROBE4", label, "starts with backtick:", value.startsWith(BACKTICK), "ends with backtick:", value.endsWith(BACKTICK));
}

// 5. Input and output ids from action.yml appear inside code spans of the Inputs and Outputs lines.
const action = readFileSync(".github/actions/repo-graph-action/action.yml", "utf8");
const sectionIds = (section: "inputs" | "outputs"): string[] => {
  const lines = action.split("\n");
  const start = lines.findIndex((line) => line === `${section}:`);
  const ids: string[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    const match = /^  ([A-Za-z][A-Za-z0-9-]*):\s*$/.exec(lines[i]);
    if (match) ids.push(match[1]);
    else if (!lines[i].startsWith("  ")) break;
  }
  return ids;
};
const labeled = (label: string): string => LINES.find((l) => l.trim().startsWith(`${label}:`)) ?? "";
const spansOf = (line: string): string[] => [...line.matchAll(new RegExp(BACKTICK + "([^" + BACKTICK + "]*)" + BACKTICK, "g"))].map((m) => m[1]);
for (const section of ["inputs", "outputs"] as const) {
  const ids = sectionIds(section);
  const label = section === "inputs" ? "Inputs" : "Outputs";
  const spans = spansOf(labeled(label));
  console.log("PROBE5", label, "ids:", ids.join(","), "| in code spans:", ids.every((id) => spans.includes(id)));
}

// 6. Repair clauses present.
console.log("PROBE6 memory repair:", /Raise the limit/.test(labeled("Memory stop")));
console.log("PROBE6 checkout repair:", /fetch-depth/.test(labeled("Failed base checkout")));
