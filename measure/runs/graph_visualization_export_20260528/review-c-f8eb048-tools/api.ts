// Review C scratch: call selectExportGraph as an API user (the future CLI) would.
// Usage: bun api.ts <scratch-root>
// Builds a small project, scans it with the real CLI, then probes the engine.
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";

const scratch = process.argv[2];
if (!scratch) throw new Error("scratch root argument required");
const proj = join(scratch, "proj");
const dbPath = join(scratch, "proj.db");
rmSync(proj, { recursive: true, force: true });
rmSync(dbPath, { force: true });
mkdirSync(join(proj, "src"), { recursive: true });
writeFileSync(
  join(proj, "src/a.ts"),
  `import { readFileSync } from "fs";\nexport function alpha() { beta(); return readFileSync("x"); }\nexport function beta() { return 1; }\nexport class Box { run() { alpha(); } }\n`,
);
writeFileSync(
  join(proj, "src/b.ts"),
  `import { alpha } from "./a";\nexport function gamma() { alpha(); console.log("x"); }\nexport function dup() { return 1; }\n`,
);
writeFileSync(join(proj, "src/c.ts"), `export function dup() { return 2; }\n`);
writeFileSync(join(proj, "package.json"), `{"name":"proj"}`);

const scan = Bun.spawnSync(["bun", "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", "scan", proj, dbPath], {
  cwd: scratch,
  env: { ...process.env, TMPDIR: join(scratch, "tmp") },
});
if (scan.exitCode !== 0) throw new Error("scan failed: " + scan.stderr.toString());

const db = new Database(dbPath, { readonly: true });
const show = (label: string, value: unknown) => console.log(`\n## ${label}\n` + JSON.stringify(value, null, 1));
const counts = (r: ReturnType<typeof selectExportGraph>) =>
  r.kind === "ok" ? { kind: r.kind, nodes: r.graph.nodes.length, edges: r.graph.edges.length, notes: r.notes } : r;

show("default", counts(selectExportGraph(db, {})));
show("package root + calls", counts(selectExportGraph(db, { packages: ["root"], edgeTypes: ["calls"] })));
show("unknown type", counts(selectExportGraph(db, { nodeTypes: ["widget"] })));
show("from nosuch", selectExportGraph(db, { from: "nosuch" }));
show("from dup (ambiguous)", selectExportGraph(db, { from: "dup" }));
show("from alpha depth 2", counts(selectExportGraph(db, { from: "alpha", depth: 2 })));

// depth probes: the CLI parser validates, but the engine takes any number
for (const depth of [0, -1, 2.5, Number.NaN, 11, 100, Number.POSITIVE_INFINITY]) {
  const r = selectExportGraph(db, { from: "alpha", depth });
  show(`depth=${depth}`, counts(r));
}

// depth without from: ignored and no clamp note
show("depth 50 no from", counts(selectExportGraph(db, { depth: 50 })));

// from empty string: how does the engine treat it
show("from empty string", (() => {
  const r = selectExportGraph(db, { from: "" });
  return r.kind === "ambiguous" ? { kind: r.kind, query: r.query, candidates: r.candidates.length } : counts(r);
})());

// empty arrays equal absent
const a = JSON.stringify(selectExportGraph(db, {}));
const b = JSON.stringify(selectExportGraph(db, { packages: [], nodeTypes: [], edgeTypes: [] }));
show("empty arrays == absent", a === b);

// determinism: two calls, identical JSON
const r1 = JSON.stringify(selectExportGraph(db, { from: "alpha", depth: 3 }));
const r2 = JSON.stringify(selectExportGraph(db, { from: "alpha", depth: 3 }));
show("repeat call equal", r1 === r2);

// ambiguous candidate order (no ORDER BY in resolveNode): sorted by id?
const amb = selectExportGraph(db, { from: "dup" });
if (amb.kind === "ambiguous") {
  const ids = amb.candidates.map((c) => c.id);
  show("ambiguous ids sorted by id?", { ids, sorted: JSON.stringify(ids) === JSON.stringify([...ids].sort()) });
  show("ambiguous candidate paths", amb.candidates.map((c) => c.filePath));
}

// the result must not alias the engine state: mutate and call again
const first = selectExportGraph(db, {});
if (first.kind === "ok") first.notes.push("mutated");
const second = selectExportGraph(db, {});
show("no aliasing", second.kind === "ok" ? second.notes : "n/a");

// read-only handle stays usable and the file does not change
show("db wal/shm files", { wal: existsSync(dbPath + "-wal"), shm: existsSync(dbPath + "-shm") });

// options object is not mutated
const opts = { packages: ["root"], nodeTypes: ["function"], edgeTypes: ["calls"], from: "alpha", depth: 50 };
const snapshot = JSON.stringify(opts);
selectExportGraph(db, opts);
show("options not mutated", JSON.stringify(opts) === snapshot);

db.close();
