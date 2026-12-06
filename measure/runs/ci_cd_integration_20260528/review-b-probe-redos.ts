// Review B probe 4c: one pathological case per process (external timeout wraps it).
const { matchesCriticalPath } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-inputs.ts"
);
const kind = process.argv[2];
const start = performance.now();
let result: unknown;
switch (kind) {
  case "ka20_b50000": result = matchesCriticalPath("a".repeat(19) + "b".repeat(50000), ["**a".repeat(20)]); break;
  case "ka20_b4000": result = matchesCriticalPath("a".repeat(19) + "b".repeat(4000), ["**a".repeat(20)]); break;
  case "ka11_b4000": result = matchesCriticalPath("a".repeat(10) + "b".repeat(4000), ["**a".repeat(11)]); break;
  case "ka15_b2000": result = matchesCriticalPath("a".repeat(14) + "b".repeat(2000), ["**a".repeat(15)]); break;
  case "ka10_b1000": result = matchesCriticalPath("a".repeat(9) + "b".repeat(1000), ["**a".repeat(10)]); break;
  default: throw new Error("unknown case");
}
console.log(`${kind}: ${(performance.now() - start).toFixed(1)} ms, result=${JSON.stringify(result)}`);
