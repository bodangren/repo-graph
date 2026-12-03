import { statSync, readFileSync } from "fs";
import { createHash } from "crypto";

// Programmatic checks for review C r2. Reads only. Writes nothing.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-a24548c";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const env = { ...process.env, TMPDIR: `${S}/tmp` };
const diff = (...a: string[]) => {
  const t0 = performance.now();
  const r = Bun.spawnSync(["bun", REPO_GRAPH, "diff", ...a], { cwd: `${S}/cwd`, env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString(), ms: Math.round(performance.now() - t0) };
};
const same = (x: { code: number; out: string; err: string }, y: { code: number; out: string; err: string }) =>
  x.code === y.code && x.out === y.out && x.err === y.err;
const lines = (s: string) => s.split("\n").filter((l) => l !== "");

// ---- Scale: 501 stale + 1 added + 1 symlink (staged) ----
{
  const j = diff(`${S}/scale.db`, "HEAD", "--json");
  const h = diff(`${S}/scale.db`, "HEAD");
  const rep = JSON.parse(j.out);
  const files = rep.files as Array<Record<string, any>>;
  const budget = files.filter((f) => f.deltaReason === "over-budget").map((f) => f.path);
  const unsafe = files.filter((f) => f.deltaReason === "unsafe-path").map((f) => f.path);
  const integer = files.filter((f) => f.nodes && f.nodes.added !== null);
  console.log("## scale (HEAD, working tree)");
  console.log("exit json/human:", j.code, h.code, "ms:", j.ms, h.ms, "files:", files.length);
  console.log("over-budget files:", JSON.stringify(budget));
  console.log("unsafe-path files:", JSON.stringify(unsafe));
  console.log("integer-count files:", integer.length, "modified with integer:", integer.filter((f) => f.status === "modified").length);
  console.log("zadded:", JSON.stringify(files.find((f) => f.path === "src/zadded.ts")));
  console.log("zlink:", JSON.stringify(files.find((f) => f.path === "src/zlink.ts")));
  console.log("totals:", JSON.stringify(rep.totals));
  console.log("stderr json:", JSON.stringify(j.err));
  console.log("stderr human equal:", j.err === h.err);
  const stderrLines = lines(j.err);
  console.log("stderr line count:", stderrLines.length);
  console.log("budget line only names f0500:", stderrLines[0] === "Diff parse budget 500 exceeded; over-budget skipped: src/f0500.ts");
  console.log("unsafe line:", stderrLines[1] === "Diff skipped unsafe path: src/zlink.ts");
  const hl = lines(h.out);
  console.log("human zlink line:", hl.find((l) => l.includes("zlink")));
  console.log("human f0500 line:", hl.find((l) => l.includes("f0500")));
  console.log("human Totals line:", hl.find((l) => l.startsWith("Totals:")));
  const sumNodes = { added: 0, removed: 0, changed: 0 };
  const sumEdges = { added: 0, removed: 0 };
  for (const f of integer) {
    sumNodes.added += f.nodes.added; sumNodes.removed += f.nodes.removed; sumNodes.changed += f.nodes.changed;
    sumEdges.added += f.edges.added; sumEdges.removed += f.edges.removed;
  }
  console.log("totals equal sums:", JSON.stringify(sumNodes) === JSON.stringify(rep.totals.nodes) && JSON.stringify(sumEdges) === JSON.stringify(rep.totals.edges));
  const j2 = diff(`${S}/scale.db`, "HEAD", "--json");
  const h2 = diff(`${S}/scale.db`, "HEAD");
  console.log("scale determinism json/human:", same(j, j2), same(h, h2));
}

// ---- Key order ----
{
  const j = diff(`${S}/db1.db`, "HEAD~2", "--json");
  const rep = JSON.parse(j.out);
  console.log("## key order (db1 HEAD~2)");
  console.log("top:", Object.keys(rep).join(","));
  const orders = new Set(rep.files.map((f: object) => Object.keys(f).join(",")));
  for (const o of orders) console.log("files[]:", o);
  const unsafeEntry = rep.files.find((f: any) => f.deltaReason === "unsafe-path");
  console.log("unsafe entry keys:", Object.keys(unsafeEntry).join(","), "nodes keys:", Object.keys(unsafeEntry.nodes).join(","), "edges keys:", Object.keys(unsafeEntry.edges).join(","));
  console.log("totals keys:", Object.keys(rep.totals).join(","), Object.keys(rep.totals.nodes).join(","), Object.keys(rep.totals.edges).join(","));
  const allNullIff = rep.files.every((f: any) => {
    const nulls = f.nodes && f.nodes.added === null;
    return ("deltaReason" in f) === !!nulls;
  });
  console.log("deltaReason present iff counts null:", allNullIff);
  console.log("reasons seen:", [...new Set(rep.files.map((f: any) => f.deltaReason).filter(Boolean))].join(","));
}

// ---- Determinism with symlinks in the diff ----
for (const [db, ref, mode] of [
  ["db1.db", "HEAD~2", []],
  ["db1.db", "HEAD~2", ["--json"]],
  ["db1.db", "HEAD~2", ["--committed"]],
  ["db1.db", "HEAD~2", ["--committed", "--json"]],
  ["db2.db", "HEAD~2", []],
  ["db2.db", "HEAD~2", ["--json"]],
] as Array<[string, string, string[]]>) {
  const runs = [0, 1, 2].map(() => diff(`${S}/${db}`, ref, ...mode));
  console.log(`## determinism ${db} ${ref} ${mode.join(" ") || "(human)"}:`, runs.every((r) => same(r, runs[0]!)), "exit", runs[0]!.code);
}

// ---- Closure budget ----
for (const [db, ref, mode] of [
  ["closure.db", "HEAD~2", []],
  ["closure.db", "HEAD~2", ["--json"]],
  ["closure.db", "HEAD~2", ["--committed"]],
  ["closure-unsafe.db", "HEAD~2", []],
] as Array<[string, string, string[]]>) {
  const r = diff(`${S}/${db}`, ref, ...mode);
  console.log(`## closure ${db} ${ref} ${mode.join(" ")}: exit ${r.code} stdout_bytes ${r.out.length} stderr ${JSON.stringify(r.err.trim().slice(0, 300))}`);
}

// ---- Error exit codes ----
for (const a of [
  [`${S}/db1.db`, "no-such-ref", "--json"],
  [`${S}/nope.db`, "HEAD"],
  [`${S}/db1.db`, "HEAD", "--bogus"],
  [`${S}/db1.db`, "HEAD", "--depth", "0"],
]) {
  const r = diff(...a);
  console.log(`## error ${a.slice(1).join(" ")}: exit ${r.code} stdout_bytes ${r.out.length} stderr ${JSON.stringify(r.err.trim().slice(0, 120))}`);
}

// ---- Real repo, read-only ----
{
  const db = "/home/daniebo/Desktop/repo-graph/graph.db";
  const sha = () => createHash("sha256").update(readFileSync(db)).digest("hex").slice(0, 12);
  const m = () => statSync(db).mtimeMs;
  const before = [sha(), m()];
  const r = diff(db, "HEAD~12");
  const after = [sha(), m()];
  console.log("## real repo graph.db HEAD~12: exit", r.code, "ms", r.ms, "stderr", JSON.stringify(r.err.trim().slice(0, 200)), "db unchanged:", before[0] === after[0] && before[1] === after[1], before[0]);
  console.log(r.out.split("\n").slice(-4).join("\n"));
}
