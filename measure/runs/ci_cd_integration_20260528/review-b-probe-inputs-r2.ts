import { parseActionInputs, matchesCriticalPath } from "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts";

// F10: unbounded baseRef and control characters.
const big = "x".repeat(2 * 1024 * 1024);
const parsed = parseActionInputs({ "INPUT_BASE-REF": big, "INPUT_WORKING-DIRECTORY": "a\u0000b\nc\u001bd" });
console.log("BIG_BASE_REF_LEN", parsed.baseRef.length);
console.log("CONTROL_IN_WORKDIR", JSON.stringify(parsed.workingDirectory));

// Prototype pollution attempt.
const hostile = parseActionInputs(JSON.parse('{"__proto__":{"polluted":1},"constructor":{"prototype":{"polluted":2}}}'));
console.log("POLLUTION", ({} as Record<string, unknown>)["polluted"], Object.keys(hostile).join(","));

// Usage error text does not echo the value.
try {
  parseActionInputs({ "INPUT-COMMENT-ON-PR": "yes\n@org/team" });
} catch (error) {
  console.log("USAGE_ERROR", JSON.stringify((error as Error).message));
}
try {
  parseActionInputs({ "INPUT-COMMENT-ON-PR": "yes" });
} catch (error) {
  console.log("USAGE_ERROR_PLAIN", JSON.stringify((error as Error).message));
}

// A very large trusted glob: linear product cost.
const time = (label: string, fn: () => void) => {
  const start = performance.now();
  fn();
  console.log(label, (performance.now() - start).toFixed(1), "ms");
};
for (const k of [5000, 20000, 100000]) {
  const glob = "**a".repeat(k);
  const path = "a".repeat(19) + "b".repeat(4000);
  time(`GIANT_GLOB_k${k}`, () => console.log("  result", matchesCriticalPath(path, [glob])));
}

// A 1 MB critical-paths list from the workflow.
const list = Array.from({ length: 20000 }, (_, i) => `src/pkg${i}/**/*.ts`).join(",");
time("CRITICAL_LIST_20000", () => {
  const inputs = parseActionInputs({ "INPUT_CRITICAL-PATHS": list });
  console.log("  count", inputs.criticalPaths.length, "match", matchesCriticalPath("src/pkg19999/a.ts", inputs.criticalPaths));
});
