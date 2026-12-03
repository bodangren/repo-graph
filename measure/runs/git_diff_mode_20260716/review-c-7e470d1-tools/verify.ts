import { copyFileSync, writeFileSync, mkdirSync } from "fs";
import { Database } from "bun:sqlite";
import { execFileSync } from "child_process";

// Programmatic checks for review C, Phase 3. Writes only under the scratch root.
const S = "/home/daniebo/.cache/repo-graph-scratch/review-c-7e470d1";
const REPO_GRAPH = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const root = `${S}/repo`;
const env = { ...process.env, TMPDIR: `${S}/tmp` };
type R = { code: number; out: string; err: string };
const rg = (...a: string[]): R => {
  const r = Bun.spawnSync(["bun", REPO_GRAPH, ...a], { cwd: `${S}/cwd`, env });
  return { code: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};
const diff = (...a: string[]): R => rg("diff", ...a);
const same = (x: R, y: R) => x.code === y.code && x.out === y.out && x.err === y.err;
const lines = (s: string) => s.split("\n").filter((l) => l !== "");
const keys = (o: object) => Object.keys(o).join(",");

// ---- A. JSON shape, order, determinism ----
{
  const j = diff(`${S}/base.db`, "HEAD", "--json");
  const rep = JSON.parse(j.out);
  console.log("## A base.db HEAD --json: exit", j.code, "stdout parses as one JSON doc");
  console.log("top keys:", keys(rep));
  console.log("blastRadius entry keys:", [...new Set(rep.blastRadius.map((b: object) => keys(b)))].join(" | "));
  console.log("dependents entry keys:", [...new Set(rep.blastRadius.flatMap((b: any) => b.dependents.map((d: object) => keys(d))))].join(" | "));
  console.log("group values:", [...new Set(rep.blastRadius.flatMap((b: any) => b.dependents.map((d: any) => d.group)))].sort().join(","));
  console.log("blastRadius count == files count:", rep.blastRadius.length === rep.files.length, rep.blastRadius.length);
  console.log("count==len:", rep.blastRadius.every((b: any) => b.dependentCount === b.dependents.length));
  const order = rep.blastRadius.map((b: any) => `${b.file}(${b.dependentCount})`);
  console.log("order:", order.join(" "));
  const sorted = [...rep.blastRadius].sort((a: any, b: any) => b.dependentCount - a.dependentCount || (a.file < b.file ? -1 : 1));
  console.log("order == count desc, path asc:", JSON.stringify(sorted.map((b: any) => b.file)) === JSON.stringify(rep.blastRadius.map((b: any) => b.file)));
  console.log("dependents sorted by path:", rep.blastRadius.every((b: any) => b.dependents.every((d: any, i: number, a: any[]) => i === 0 || a[i - 1].path < d.path)));
  console.log("no self entry:", rep.blastRadius.every((b: any) => b.dependents.every((d: any) => d.path !== b.file)));
  console.log("depth:", rep.depth, "scope in report:", "scope" in rep);
  console.log("warnings count:", rep.warnings.length, "== stderr lines:", lines(j.err).length, "equal in order:", JSON.stringify(rep.warnings) === JSON.stringify(lines(j.err)));
  const tests = rep.blastRadius.find((b: any) => b.file === "src/core.ts").dependents.filter((d: any) => d.group === "test").map((d: any) => d.path);
  console.log("core test group:", JSON.stringify(tests));
  const rs = [0, 1, 2].map(() => diff(`${S}/base.db`, "HEAD", "--json"));
  const hs = [0, 1, 2].map(() => diff(`${S}/base.db`, "HEAD"));
  const d3 = [0, 1, 2].map(() => diff(`${S}/base.db`, "HEAD", "--depth", "3"));
  console.log("determinism json/human/depth3:", rs.every((r) => same(r, rs[0]!)), hs.every((r) => same(r, hs[0]!)), d3.every((r) => same(r, d3[0]!)));
}

// ---- B. depth 3 equals `affected` oracle ----
{
  for (const depth of ["1", "2", "3"]) {
    const j = JSON.parse(diff(`${S}/base.db`, "HEAD", "--json", "--depth", depth).out);
    const core = j.blastRadius.find((b: any) => b.file === "src/core.ts").dependents.map((d: any) => d.path).sort();
    const a = rg("affected", `${S}/base.db`, `${root}/src/core.ts`, "--depth", depth, "--json");
    const ap = JSON.parse(a.out);
    const paths = (ap.affected ?? ap.files ?? ap).map((e: any) => (e.path ?? e).replace(/^\.\//, "")).filter((p: string) => p !== "src/core.ts").sort();
    console.log(`## B depth ${depth}: diff core dependents == affected paths:`, JSON.stringify(core) === JSON.stringify(paths), core.length, paths.length);
  }
}

// ---- C. scope ----
for (const scope of ["src/", "src", "./src", "src2/", "nomatch/", "", `${root}/src/`]) {
  const j = diff(`${S}/base.db`, "HEAD", "--json", "--scope", scope);
  const rep = j.code === 0 ? JSON.parse(j.out) : undefined;
  const core = rep?.blastRadius.find((b: any) => b.file === "src/core.ts");
  console.log(`## C scope ${JSON.stringify(scope)}: exit ${j.code} scopeKey=${rep && JSON.stringify(rep.scope)} files=${rep?.files.length} core count=${core?.dependentCount} paths=${core?.dependents.map((d: any) => d.path).join(",")} stderr=${JSON.stringify(j.err.slice(0, 80))}`);
}
{
  const h = diff(`${S}/base.db`, "HEAD", "--scope", "src2/");
  console.log("## C human --scope src2/ first lines after Totals:");
  console.log(h.out.split("\n").slice(10, 16).join("\n"));
}

// ---- D. depth edge values ----
for (const d of ["0", "1", "10", "11", "100", "abc", "-1", "1.5", "1e1", "010", "99999999999999999999", ""]) {
  const j = diff(`${S}/base.db`, "HEAD", "--json", "--depth", d);
  let depthKey: unknown = "-";
  let warnN = "-";
  if (j.code === 0) {
    const rep = JSON.parse(j.out);
    depthKey = rep.depth;
    warnN = String(rep.warnings.filter((w: string) => /depth/i.test(w)).length);
  }
  const depthLines = lines(j.err).filter((l) => /depth/i.test(l));
  console.log(`## D --depth ${JSON.stringify(d)}: exit ${j.code} jsonDepth=${depthKey} depthWarningsInJson=${warnN} stderrDepthLines=${depthLines.length} stdout_bytes=${j.out.length} first_err=${JSON.stringify(depthLines[0]?.slice(0, 110) ?? lines(j.err)[0]?.slice(0, 110))}`);
}
{
  const a = diff(`${S}/base.db`, "HEAD", "--depth", "11");
  console.log("## D human --depth 11: stderr depth lines", lines(a.err).filter((l) => /depth/i.test(l)).length, "human stdout mentions depth:", /depth/i.test(a.out));
  const b = diff(`${S}/base.db`, "HEAD", "--depth", "10");
  console.log("## D human --depth 10: stderr depth lines", lines(b.err).filter((l) => /depth/i.test(l)).length);
  const c = diff(`${S}/base.db`, "HEAD", "-d", "2", "-j");
  console.log("## D -d 2 -j: exit", c.code, "depth", JSON.parse(c.out).depth);
}

// ---- E. strict ----
{
  const a = diff(`${S}/base.db`, "HEAD", "--strict");
  console.log("## E base.db HEAD --strict: exit", a.code, "stdout_bytes", a.out.length);
  const b = diff(`${S}/base.db`, "HEAD", "--strict", "--json");
  console.log("## E base.db HEAD --strict --json: exit", b.code, "json parses", !!JSON.parse(b.out).blastRadius);
  // all.db: scan of the current tree -> all changed files current
  execFileSync("bun", [REPO_GRAPH, "scan", root, `${S}/all.db`], { cwd: `${S}/cwd`, env, stdio: "ignore" });
  const c = diff(`${S}/all.db`, "HEAD", "--strict");
  console.log("## E all.db HEAD --strict (all current): exit", c.code);
  console.log(lines(c.err).map((l) => l.slice(0, 400)).join("\n"));
  const d = diff(`${S}/all.db`, "HEAD", "--strict", "--json");
  const drep = JSON.parse(d.out);
  console.log("all.db counts null for modified:", drep.files.filter((f: any) => f.status === "modified").every((f: any) => f.nodes.added === null && f.deltaReason === "scan-current"));
  console.log("all.db blast radius still computed: core count", drep.blastRadius.find((b: any) => b.file === "src/core.ts").dependentCount);
  console.log("all.db warnings equal stderr:", JSON.stringify(drep.warnings) === JSON.stringify(lines(d.err)));
  const e = diff(`${S}/cur.db`, "HEAD", "--depth", "11", "--json");
  const erep = JSON.parse(e.out);
  console.log("## E cur.db HEAD --depth 11 --json: exit", e.code, "warnings==stderr:", JSON.stringify(erep.warnings) === JSON.stringify(lines(e.err)));
  console.log("warning kinds in order:", erep.warnings.map((w: string) => w.split(";")[0]!.slice(0, 40)).join(" | "));
  const f = diff(`${S}/base.db`, "HEAD", "--committed", "--strict");
  console.log("## E base.db HEAD --committed --strict: exit", f.code, "stderr_bytes", f.err.length);
}

// ---- F. errors ----
for (const a of [
  [`${S}/base.db`, "no-such-ref", "--json"],
  [`${S}/nope.db`, "HEAD", "--json"],
  [`${S}/base.db`, "HEAD", "--bogus"],
  [`${S}/base.db`, "HEAD", "--depth"],
  [`${S}/base.db`, "HEAD", "--scope"],
  [`${S}/base.db`, "HEAD", "--scope", "--strict"],
  [`${S}/base.db`, "HEAD", "--depth=3"],
  [`${S}/base.db`, "HEAD", "--strict", "--strict"],
  [`${S}/base.db`, "HEAD", "--depth", "2", "--depth", "3"],
  [`${S}/base.db`],
]) {
  const r = diff(...a);
  console.log(`## F ${a.slice(1).join(" ")}: exit ${r.code} stdout_bytes ${r.out.length} stderr ${JSON.stringify(r.err.trim().slice(0, 140))}`);
}
{
  // exit 4: a file that is not a SQLite database
  writeFileSync(`${S}/garbage.db`, "this is not a database\n".repeat(100));
  const r = diff(`${S}/garbage.db`, "HEAD");
  console.log("## F garbage.db: exit", r.code, "stdout_bytes", r.out.length, "stderr", JSON.stringify(r.err.trim().slice(0, 160)));
  // DB with project_root but no nodes table
  const dbp = `${S}/bad-schema.db`;
  const db = new Database(dbp, { create: true });
  db.run("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
  db.run("INSERT INTO meta VALUES ('project_root', ?)", [root]);
  db.close();
  const r2 = diff(dbp, "HEAD");
  console.log("## F bad-schema.db: exit", r2.code, "stdout_bytes", r2.out.length, "stderr", JSON.stringify(r2.err.trim().slice(0, 160)));
}

// ---- G. closure budget, exit 2 ----
{
  copyFileSync(`${S}/base.db`, `${S}/closure.db`);
  const db = new Database(`${S}/closure.db`);
  const ins = db.prepare("INSERT INTO nodes (id, type, name, file_path) VALUES (?, ?, ?, ?)");
  const edge = db.prepare("INSERT INTO edges (source, target, type, direction, weight, metadata) VALUES (?, ?, ?, ?, ?, ?)");
  for (let i = 0; i < 1001; i++) {
    const p = `${root}/src/synth${i}.ts`;
    ins.run(`file:${p}`, "file", `synth${i}`, p);
    edge.run(`file:${p}`, `file:${root}/src/core.ts`, "imports", "forward", 1, null);
  }
  db.close();
  for (const m of [[], ["--json"], ["--strict"]]) {
    const r = diff(`${S}/closure.db`, "HEAD", ...m);
    console.log(`## G closure.db HEAD ${m.join(" ")}: exit ${r.code} stdout_bytes ${r.out.length} stderr ${JSON.stringify(r.err.trim())}`);
  }
}
