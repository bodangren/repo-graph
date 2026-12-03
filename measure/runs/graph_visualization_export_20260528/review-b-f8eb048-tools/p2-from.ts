// p2: --from with hostile text through resolveNode (bound parameters, LIKE escaping).
import { Database } from "bun:sqlite";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { ROOT, SCRATCH, fill, makeDb, sha, short } from "./lib";
import { join } from "path";

const nodes = [
  { id: "n1", type: "function", name: "alpha", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n2", type: "function", name: "Ärger", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n3", type: "function", name: "per%cent", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n4", type: "function", name: "under_score", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n5", type: "function", name: "back\\slash", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n6", type: "function", name: "back\\xlash", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n7", type: "function", name: "nul\u0000mid", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n8", type: "function", name: "nulXmid", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n9", type: "function", name: "it's", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n10", type: "function", name: "new\nline", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n11", type: "function", name: "emoji😀x", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n12", type: "function", name: "ÄÖ", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n13", type: "function", name: "xyz", file_path: `${ROOT}/a.ts`, package_id: "p" },
  { id: "n14", type: "function", name: "abc", file_path: `${ROOT}/a.ts`, package_id: "p" },
];
const db0 = makeDb("p2.db");
fill(db0, nodes, [{ source: "n1", target: "n13", type: "calls" }]);
db0.close();
const path = join(SCRATCH, "p2.db");
const before = sha(path);
const db = new Database(path, { readonly: true });

function probe(label: string, from: string) {
  const t0 = performance.now();
  let out: string;
  try {
    const r = selectExportGraph(db, { from });
    if (r.kind === "ok") out = `ok nodes=${r.graph.nodes.map((n) => n.name).join("|")}`;
    else if (r.kind === "ambiguous") out = `ambiguous n=${r.candidates.length} ${short(r.candidates.map((c) => c.name).slice(0, 6).join("|"), 60)}`;
    else out = "none";
  } catch (e: any) {
    out = `THROW ${e?.constructor?.name}: ${short(String(e?.message), 100)}`;
  }
  console.log(`${label.padEnd(26)} -> ${out} [${(performance.now() - t0).toFixed(0)} ms]`);
}

probe("alpha (control)", "alpha");
probe("sql injection", "'; DROP TABLE nodes; --");
probe("sql injection 2", "x' OR '1'='1");
probe("union", "' UNION SELECT 1,2,3,4 --");
probe("%", "%");
probe("_", "_");
probe("%%", "%%");
probe("empty", "");
probe("space", " ");
probe("per%cent", "per%cent");
probe("per%", "per%");
probe("under_score", "under_score");
probe("under_", "under_");
probe("back\\slash literal", "back\\slash");
probe("trailing backslash b\\", "back\\");
probe("single backslash", "\\");
probe("backslash+underscore", "\\_");
probe("a\\ (trailing)", "alpha\\");
probe("alph\\%", "alph\\%");
probe("NUL probe 'nul\\0mid'", "nul\u0000mid");
probe("NUL prefix 'nul\\0'", "nul\u0000");
probe("NUL only", "\u0000");
probe("newline", "new\nline");
probe("quote it's", "it's");
probe("unicode ÄRGER upper", "Ärger");
probe("unicode ärger lower", "ärger");
probe("unicode ÄÖ", "ÄÖ");
probe("unicode äö", "äö");
probe("emoji", "emoji😀");
probe("lone surrogate", "\ud800");
probe("lone surrogate+x", "x\udc00y");
probe("1MB", "x".repeat(1_000_000));
probe("49990 chars", "x".repeat(49990));
probe("60000 chars", "x".repeat(60000));
probe("100000 chars", "x".repeat(100000));
probe("'%' x 100000", "%".repeat(100000));
probe("'%_' x 1000 (complex)", "%_".repeat(1000));
probe("path-like absolute", "/etc/passwd");
probe("path traversal", "../../etc/passwd");
probe("file: id of absent", "file:/etc/passwd");

// tables intact
const c = db.prepare("SELECT COUNT(*) AS c FROM nodes").get() as { c: number };
console.log("nodes still", c.c, "; sha unchanged", sha(path) === before);
