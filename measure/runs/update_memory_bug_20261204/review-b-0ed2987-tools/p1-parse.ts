/**
 * Probe p1: hostile REPO_GRAPH_MAX_RSS_MB value parsing.
 *
 * Calls the production parser directly and records the result or the thrown
 * message. Also checks that the error message never echoes the raw value, so a
 * control character in the environment cannot reach stderr through it.
 */
const MOD = "/home/daniebo/Desktop/repo-graph/graphing-tools/memory-guard.ts";

interface Row {
  label: string;
  input: string | undefined;
  outcome: "limit" | "disabled" | "usage";
  value?: number | null;
  message?: string;
  echoesRaw: boolean;
}

const mod = (await import(MOD)) as {
  parseMemoryLimit: (raw?: string) => number | null;
  checkMemoryBudget: (
    stage: string,
    options: { limitBytes?: number | null; readRss?: number | (() => number) },
  ) => void;
  MemoryBudgetError: new (...args: never[]) => Error;
};

const cases: Array<[string, string | undefined]> = [
  ["unset", undefined],
  ["empty", ""],
  ["one", "1"],
  ["zero", "0"],
  ["zero-zero", "00"],
  ["zero-dot-zero", "0.0"],
  ["off", "off"],
  ["OFF", "OFF"],
  ["spaced-off", " off "],
  ["negative", "-1"],
  ["negative-zero", "-0"],
  ["float", "64.5"],
  ["scientific", "1e3"],
  ["hex", "0x10"],
  ["NaN", "NaN"],
  ["Infinity", "Infinity"],
  ["plus", "+64"],
  ["leading-zero", "064"],
  ["trailing-space", "64 "],
  ["leading-space", " 64"],
  ["inner-space", "6 4"],
  ["tab", "\t64"],
  ["newline", "64\n"],
  ["unicode-arabic-digit", "\u0664\u0665"],
  ["unicode-fullwidth", "\uFF16\uFF14"],
  ["nul-inside", "12\u000012"],
  ["nul-leading", "\u000012"],
  ["bell-inside", "1\u00072"],
  ["esc-inside", "\u001b[31m64"],
  ["bidi", "\u202E64"],
  ["huge-21-digits", "999999999999999999999"],
  ["huge-400-digits", "9".repeat(400)],
  ["safe-max", "9007199254740991"],
  ["safe-max-plus-one", "9007199254740992"],
  ["safe-max-plus-two", "9007199254740993"],
  ["very-long-digits-1e6", "1".repeat(1_000_000)],
  ["very-long-mixed-1e6", "1".repeat(500_000) + "x" + "2".repeat(500_000)],
];

const rows: Row[] = [];
const t0 = performance.now();
for (const [label, input] of cases) {
  const start = performance.now();
  try {
    const value = mod.parseMemoryLimit(input);
    rows.push({
      label,
      input: redact(input),
      outcome: value === null ? "disabled" : "limit",
      value,
      echoesRaw: false,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const raw = input ?? "";
    rows.push({
      label,
      input: redact(input),
      outcome: "usage",
      message,
      echoesRaw: raw !== "" && message.includes(raw),
    });
  }
  const took = performance.now() - start;
  if (took > 500) rows.push({
    label: `${label} (slow)`,
    input: redact(input),
    outcome: "limit",
    value: -1,
    message: `parse took ${Math.round(took)} ms`,
    echoesRaw: false,
  });
}
const parseMs = Math.round(performance.now() - t0);

// Deterministic budget check behaviour.
const results: Array<{ check: string; threw: boolean; message?: string; limitMiB?: number }> = [];
function budget(label: string, limitBytes: number | null, rss: number): void {
  try {
    mod.checkMemoryBudget("scan-batch", { limitBytes, readRss: rss });
    results.push({ check: label, threw: false });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    results.push({ check: label, threw: true, message });
  }
}
const MiB = 1024 * 1024;
budget("disabled-null", null, 5_000 * MiB);
budget("one-mib-rss-134", 1 * MiB, 134 * MiB);
budget("equal-limit", 64 * MiB, 64 * MiB);
budget("just-below", 64 * MiB, 64 * MiB - 1);
budget("just-above", 64 * MiB, 64 * MiB + 1);
try {
  mod.checkMemoryBudget("scan-batch", { limitBytes: 4096 * MiB });
  results.push({ check: "live-rss-default", threw: false });
} catch (err) {
  results.push({ check: "live-rss-default", threw: true, message: err instanceof Error ? err.message : String(err) });
}

console.log(JSON.stringify({
  probe: "p1-parse",
  parseMs,
  rows,
  budget: results,
  controlCharsInMessages: rows.some((r) => r.message !== undefined && /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(r.message)),
  echoesRawCount: rows.filter((r) => r.echoesRaw).length,
}, null, 2));

function redact(input: string | undefined): string {
  if (input === undefined) return "<undefined>";
  if (input.length > 40) return `${JSON.stringify(input.slice(0, 20))}... (${input.length} chars)`;
  return JSON.stringify(input);
}
