// p4: hostile databases (weak schema, NULLs, wrong types, missing tables or columns).
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync } from "fs";
import { join } from "path";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { SCRATCH, sha, short } from "./lib";

mkdirSync(SCRATCH, { recursive: true });
const WEAK_NODES = "CREATE TABLE nodes (id, type, name, file_path, package_id, tags)";
const WEAK_EDGES = "CREATE TABLE edges (source, target, type)";
const META = "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)";

function mk(file: string, sql: string[], params: Array<[string, unknown[]]> = []): string {
  const path = join(SCRATCH, file);
  for (const s of ["", "-journal", "-wal", "-shm"]) {
    try {
      require("fs").unlinkSync(path + s);
    } catch {}
  }
  const db = new Database(path);
  for (const s of sql) db.exec(s);
  for (const [s, p] of params) db.prepare(s).run(...(p as any[]));
  db.close();
  return path;
}

function run(label: string, path: string, opts: any = {}) {
  const before = sha(path);
  const ro = new Database(path, { readonly: true });
  const t0 = performance.now();
  let out: string;
  try {
    const r = selectExportGraph(ro, opts);
    if (r.kind === "ok") {
      out = `ok nodes=${r.graph.nodes.length} edges=${r.graph.edges.length} notes=${short(r.notes, 100)} ids=${short(r.graph.nodes.map((n) => n.id), 70)} fp=${short(r.graph.nodes.map((n) => n.file_path), 90)}`;
    } else out = r.kind + (r.kind === "ambiguous" ? ` n=${r.candidates.length}` : "");
  } catch (e: any) {
    out = `THROW ${e?.constructor?.name}: ${short(String(e?.message), 110)}`;
  }
  ro.close();
  console.log(`${label.padEnd(34)} ${out} [${(performance.now() - t0).toFixed(0)} ms]${sha(path) === before ? "" : " DB CHANGED"}`);
}

const I = "INSERT INTO nodes VALUES (?,?,?,?,?,?)";
const IE = "INSERT INTO edges VALUES (?,?,?)";

// 1 NULL id
run("null id (weak schema)", mk("p4-1.db", [WEAK_NODES, WEAK_EDGES, META], [[I, [null, "function", "a", "/r/a.ts", "p", null]], [I, ["x", "function", "b", "/r/b.ts", "p", null]]]));
run("null id + from x", join(SCRATCH, "p4-1.db"), { from: "x" });
// 2 duplicate ids
run("duplicate ids", mk("p4-2.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["d", "function", "one", "/r/a.ts", "p", null]], [I, ["d", "class", "two", "/r/b.ts", "q", null]], [I, ["e", "function", "three", "/r/c.ts", "p", null]], [IE, ["d", "e", "calls"]]]));
run("duplicate ids + from e", join(SCRATCH, "p4-2.db"), { from: "e" });
run("duplicate ids + from d", join(SCRATCH, "p4-2.db"), { from: "d" });
// 3 integer ids
run("integer ids", mk("p4-3.db", [WEAK_NODES, WEAK_EDGES, META], [[I, [5, "function", "a", "/r/a.ts", "p", null]], [I, [6, "function", "b", "/r/b.ts", "p", null]], [IE, [5, 6, "calls"]]]));
// 4 NULL file_path, type, name
run("null file_path", mk("p4-4.db", [WEAK_NODES, WEAK_EDGES, META, "INSERT INTO meta VALUES ('project_root','/r')"], [[I, ["a", "function", "a", null, "p", null]]]));
run("null type/name", mk("p4-5.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", null, null, "", "p", null]], [I, ["b", "function", "b", "", "p", null]], [IE, ["a", "b", "calls"]]]));
run("null type/name + nodeTypes", join(SCRATCH, "p4-5.db"), { nodeTypes: ["function"] });
// 5 NULL edge columns
run("null edge cols", mk("p4-6.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", null]], [I, ["b", "function", "b", "", "p", null]], [IE, [null, "b", "calls"]], [IE, ["a", null, "calls"]], [IE, ["a", "b", null]], [IE, ["a", "b", "calls"]]]));
run("null edge type + two edges a->b", mk("p4-6b.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", null]], [I, ["b", "function", "b", "", "p", null]], [IE, ["a", "b", null]], [IE, ["a", "b", "calls"]]]));
// 6 self loops (real data shape)
run("self loop + from", mk("p4-7.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", null]], [IE, ["a", "a", "calls"]]]), { from: "a", depth: 10 });
// 7 missing columns and tables
run("no package_id column", mk("p4-8.db", ["CREATE TABLE nodes (id, type, name, file_path, tags)", WEAK_EDGES, META]));
run("no edges table", mk("p4-9.db", [WEAK_NODES, META]));
run("no nodes table", mk("p4-10.db", [WEAK_EDGES, META]));
run("no meta table", mk("p4-11.db", [WEAK_NODES, WEAK_EDGES], [[I, ["a", "function", "a", "/r/a.ts", "p", null]]]));
run("empty sqlite file", mk("p4-12.db", []));
const garbage = join(SCRATCH, "p4-garbage.db");
writeFileSync(garbage, "this is not a database ".repeat(500));
try {
  const g = new Database(garbage, { readonly: true });
  try { console.log("garbage file".padEnd(34), JSON.stringify(selectExportGraph(g, {}).kind)); } catch (e: any) { console.log("garbage file".padEnd(34), `THROW ${e?.constructor?.name}: ${short(String(e?.message), 100)}`); }
} catch (e: any) { console.log("garbage file open".padEnd(34), `THROW ${e?.constructor?.name}: ${short(String(e?.message), 100)}`); }
// 8 tags
const deep = "[".repeat(200000) + "]".repeat(200000);
run("tags BLOB", mk("p4-13.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", Buffer.from("unresolved")]]]));
run("tags integer", mk("p4-14.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", 42]]]));
run("tags JSON object", mk("p4-15.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", '{"unresolved":true}']]]));
run("tags bare string 'unresolved'", mk("p4-16.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", "unresolved"]]]));
run("tags JSON nested 200000", mk("p4-17.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", deep]]]));
run("tags 30 MB array", mk("p4-18.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", "[" + '"x",'.repeat(6_000_000) + '"unresolved"]']]]));
run("tags with unresolved first (placeholder)", mk("p4-19.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", "p", '["unresolved"]']], [I, ["b", "function", "b", "", "p", null]]]));
// 9 project_root shapes
const rootCase = (label: string, root: string | null, fp: string) =>
  run(label, mk(`p4-r-${label.replace(/\W/g, "")}.db`, [WEAK_NODES, WEAK_EDGES, META, ...(root === null ? [] : [`INSERT INTO meta VALUES ('project_root', '${root.replace(/'/g, "''")}')`])], [[I, ["a", "function", "a", fp, "p", null]]]));
rootCase("root empty string", "", "/home/user/secret/a.ts");
rootCase("root sibling prefix", "/home/u/proj", "/home/u/proj-other/secret/a.ts");
rootCase("root relative '.'", ".", "./a.ts");
rootCase("root trailing slash", "/home/u/proj/", "/home/u/proj/src/a.ts");
rootCase("root other machine (moved db)", "/home/other/proj", "/home/other/proj2/a.ts");
rootCase("file_path outside root", "/home/u/proj", "/etc/passwd");
rootCase("file_path equals root", "/home/u/proj", "/home/u/proj");
rootCase("file_path relative", "/home/u/proj", "src/a.ts");
rootCase("no project_root (abs path kept)", null, "/home/u/proj/src/a.ts");
rootCase("file_path with ..", "/home/u/proj", "/home/u/proj/../../etc/passwd");
rootCase("file_path with NUL/newline", "/home/u/proj", "/home/u/proj/a\n\u0000b.ts");
// 10 file_path integer
run("file_path integer", mk("p4-20.db", [WEAK_NODES, WEAK_EDGES, META, "INSERT INTO meta VALUES ('project_root','/r')"], [[I, ["a", "function", "a", 12345, "p", null]]]));
// 11 name null with from
run("from with null name rows", join(SCRATCH, "p4-5.db"), { from: "b" });
// 12 package_id integer
run("package_id integer", mk("p4-21.db", [WEAK_NODES, WEAK_EDGES, META], [[I, ["a", "function", "a", "", 7, null]]]), { packages: ["7"] });
