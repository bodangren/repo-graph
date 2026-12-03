import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, rmSync, statSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { createSchema } from "../../../../graphing-tools/schema";
import { resolveNode } from "../../../../graphing-tools/resolve";
import type { ExportSelectOptions, ExportSelection } from "../../../../graphing-tools/contract";

// ENGINE selects a scratch copy of export-filter.ts for the negative controls.
const engineModule = (await import(process.env.ENGINE ?? "../../../../graphing-tools/export-filter")) as {
  selectExportGraph: typeof import("../../../../graphing-tools/export-filter").selectExportGraph;
};
const { selectExportGraph } = engineModule;

// Independent live acceptance probe for the Phase 1 filter engine.
// argv[2] = scratch directory, argv[3] = scanned database (real scan).
const scratch = process.argv[2];
const liveDb = process.argv[3];

let checks = 0;
const failures: string[] = [];
function check(name: string, ok: boolean, detail = ""): void {
  checks++;
  if (!ok) failures.push(`${name}${detail ? `: ${detail}` : ""}`);
}

const byteCmp = (a: string, b: string): number => Buffer.compare(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
const EMPTY = "Note: the selection is empty; the document holds no nodes and no edges";

function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function ok(sel: ExportSelection) {
  if (sel.kind !== "ok") throw new Error(`expected ok, got ${sel.kind}`);
  return sel;
}

// ── Part A: hand-built database H (gaps in the Phase 1 tests) ─────────────

const hPath = join(scratch, "h.db");
mkdirSync(scratch, { recursive: true });
rmSync(hPath, { force: true });
{
  const db = new Database(hPath);
  createSchema(db);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)").run("project_root", "/proj");
  const n = db.prepare("INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, ?, ?, ?, ?, ?)");
  n.run("f:a1", "function", "fa", "/proj/src/z.ts", "p1", null);
  n.run("f:a2", "function", "fb", "/proj/src/a.ts", "p1", null);
  n.run("f:a3", "class", "Cx", "/proj/src/a.ts", "p2", null);
  n.run("f:a4", "function", "fc", "/proj/src/a.ts", null, null);
  n.run("f:n～", "function", "fullw", "/proj/src/a.ts", "p1", null);
  n.run("f:n\u{1F600}", "function", "emoji", "/proj/src/a.ts", "p1", null);
  n.run("f:ph1", "function", "fa", "", null, '["unresolved"]');
  n.run("f:ph2", "class", "Cx", "", null, '["unresolved"]');
  n.run("f:bad1", "function", "badtags", "/proj/src/a.ts", "p1", '{"unresolved":true}');
  n.run("f:bad2", "function", "nulltags", "/proj/src/a.ts", "p1", null);
  n.run("f:out", "function", "outside", "/elsewhere/o.ts", "p1", null);
  const e = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, ?)");
  e.run("f:a2", "f:a3", "references", "forward");
  e.run("f:a2", "f:a3", "calls", "forward");
  e.run("f:a2", "f:a3", "calls", "forward");
  e.run("f:n～", "f:n\u{1F600}", "calls", "forward");
  e.run("f:a1", "f:a2", "calls", "forward");
  e.run("f:a2", "f:ph1", "calls", "forward");
  e.run("f:bad2", "f:ph1", "calls", "forward");
  e.run("f:a1", "external:fs", "imports", "forward");
  e.run("f:a3", "f:a4", "contains", "backward");
  db.close();
}
const hHash = sha(hPath);
const h = new Database(hPath, { readonly: true });
const ids = (s: ReturnType<typeof ok>) => s.graph.nodes.map((x) => x.id);
const trip = (s: ReturnType<typeof ok>) => s.graph.edges.map((x) => `${x.source}>${x.target}:${x.type}`);

{
  const s = ok(selectExportGraph(h, {}));
  const order = ids(s);
  check("H1 nodes in UTF-8 byte order", order.every((v, i) => i === 0 || byteCmp(order[i - 1], v) <= 0));
  check("H1 U+FF5E id before U+1F600 id", order.indexOf("f:n～") < order.indexOf("f:n\u{1F600}") && order.includes("f:n～"));
  check("H1 placeholders absent", !order.includes("f:ph1") && !order.includes("f:ph2"));
  check("H1 JSON-object tags and NULL tags are not placeholders", order.includes("f:bad1") && order.includes("f:bad2"));
  const edges = trip(s);
  check("H1 same-pair edges in type order calls then references, once each", JSON.stringify(edges.filter((x) => x.startsWith("f:a2>f:a3"))) === JSON.stringify(["f:a2>f:a3:calls", "f:a2>f:a3:references"]), JSON.stringify(edges));
  check("H1 backward-stored edge kept as stored", edges.includes("f:a3>f:a4:contains"));
  check("H1 dropped note counts dangling=1 filtered=2", s.notes.length === 1 && s.notes[0] === "Dropped edges: dangling=1, filtered=2", JSON.stringify(s.notes));
  const byId = new Map(s.graph.nodes.map((x) => [x.id, x]));
  check("H1 file_path relative inside root", byId.get("f:a2")?.file_path === "./src/a.ts");
  check("H1 file_path outside root stays absolute", byId.get("f:out")?.file_path === "/elsewhere/o.ts");
  check("H1 ids keep the stored absolute text", byId.get("f:a2")?.id === "f:a2");
}
{
  const s = ok(selectExportGraph(h, { nodeTypes: ["unresolved"] }));
  check("H2 unresolved selects exactly the placeholders", JSON.stringify(ids(s)) === JSON.stringify(["f:ph1", "f:ph2"]), JSON.stringify(ids(s)));
  check("H2 empty file_path stays empty", s.graph.nodes.every((x) => x.file_path === ""));
}
{
  const s = ok(selectExportGraph(h, { nodeTypes: ["function"] }));
  check("H3 placeholder of a listed real type stays excluded", !ids(s).includes("f:ph1"));
  const s2 = ok(selectExportGraph(h, { nodeTypes: ["function", "unresolved"] }));
  check("H3 with unresolved: resolved functions plus all placeholders", ids(s2).includes("f:ph1") && ids(s2).includes("f:ph2") && !ids(s2).includes("f:a3"));
}
{
  const s = ok(selectExportGraph(h, { packages: ["p1"] }));
  check("H4 package filter keeps p1 only, no NULL package", !ids(s).includes("f:a4") && !ids(s).includes("f:a3") && ids(s).includes("f:a1"));
}
{
  const s = ok(selectExportGraph(h, { edgeTypes: ["calls"] }));
  check("H5 edge-type filter drops nodes with no kept edge", !ids(s).includes("f:a4") && !ids(s).includes("f:bad1") && ids(s).includes("f:a3"), JSON.stringify(ids(s)));
  check("H5 only calls edges", trip(s).every((x) => x.endsWith(":calls")));
}
{
  const s = ok(selectExportGraph(h, { from: "fb" }));
  check("H6 from fb depth 1 = a2 plus neighbors, placeholder not walked", JSON.stringify(ids(s)) === JSON.stringify(["f:a1", "f:a2", "f:a3"]), JSON.stringify(ids(s)));
  const s2 = ok(selectExportGraph(h, { from: "fb", depth: 2 }));
  check("H6 depth 2 reaches a4 through the backward-stored edge", ids(s2).includes("f:a4"));
  check("H6 depth 2 does not walk through a placeholder (bad2 only reachable via ph1)", !ids(s2).includes("f:bad2"), JSON.stringify(ids(s2)));
  const s3 = ok(selectExportGraph(h, { from: "fb", depth: 2, nodeTypes: ["function", "unresolved"] }));
  check("H6 with unresolved the walk passes through the placeholder to bad2", ids(s3).includes("f:ph1") && ids(s3).includes("f:bad2"), JSON.stringify(ids(s3)));
}
{
  const a = selectExportGraph(h, { from: "Cx" });
  check("H7 name shared with a placeholder is ambiguous", a.kind === "ambiguous" && a.candidates.length === 2);
  if (a.kind === "ambiguous") check("H7 candidate paths relative or empty", a.candidates.every((c) => c.filePath === "" || c.filePath.startsWith("./")), JSON.stringify(a.candidates.map((c) => c.filePath)));
  const none = selectExportGraph(h, { from: "f:ph1" });
  check("H8 placeholder root is none", none.kind === "none");
  const withUnres = selectExportGraph(h, { from: "f:ph1", nodeTypes: ["unresolved"] });
  check("H8 placeholder root resolves with unresolved", withUnres.kind === "ok" && ids(withUnres as ReturnType<typeof ok>).includes("f:ph1"));
  check("H8 absolute path is none", selectExportGraph(h, { from: "/proj/src/a.ts" }).kind === "none");
  check("H8 injection text is none", selectExportGraph(h, { from: "'; DROP TABLE nodes; --" }).kind === "none");
  check("H8 percent is none", selectExportGraph(h, { from: "%" }).kind === "none");
}
{
  const a = JSON.stringify(selectExportGraph(h, { edgeTypes: ["calls", "references"] }));
  const b = JSON.stringify(selectExportGraph(h, { edgeTypes: ["calls", "references"] }));
  check("H9 repeated call gives equal JSON", a === b);
  const s = ok(selectExportGraph(h, { from: "fb", depth: 11 }));
  check("H9 depth 11 gives one clamp note before the dropped line", s.notes.filter((x) => /depth/i.test(x)).length === 1 && /clamped to 10/.test(s.notes[0]), JSON.stringify(s.notes));
  const none = ok(selectExportGraph(h, { nodeTypes: ["widget"] }));
  check("H9 unknown type gives empty ok with the empty note only", none.graph.nodes.length === 0 && none.graph.edges.length === 0 && JSON.stringify(none.notes) === JSON.stringify([EMPTY]), JSON.stringify(none.notes));
}
h.close();
check("H db hash unchanged", sha(hPath) === hHash);

// ── Part B: real scan, independent oracle ─────────────────────────────────

const beforeHash = sha(liveDb);
const beforeMtime = statSync(liveDb).mtimeMs;
const db = new Database(liveDb, { readonly: true });

interface Row {
  id: string;
  type: string;
  package_id: string | null;
}
const rows = db.query("SELECT id, type, package_id FROM nodes").all() as Row[];
const placeholderSql = `SELECT id FROM nodes WHERE CASE WHEN json_valid(tags) THEN CASE WHEN json_type(tags) = 'array' THEN EXISTS (SELECT 1 FROM json_each(tags) WHERE value = 'unresolved') ELSE 0 END ELSE 0 END`;
const ph = new Set((db.query(placeholderSql).all() as Array<{ id: string }>).map((r) => r.id));
const nodeIds = new Set(rows.map((r) => r.id));
const triples = db.query("SELECT DISTINCT source, target, type FROM edges").all() as Array<{ source: string; target: string; type: string }>;
check("B precondition: placeholders exist", ph.size > 100, String(ph.size));
check("B precondition: dangling targets exist", triples.some((t) => !nodeIds.has(t.target) || !nodeIds.has(t.source)));

function expected(o: ExportSelectOptions): { nodes: string[]; edges: string[]; notes: string[] } | "none" {
  const types = o.nodeTypes ?? [];
  const incl = types.includes("unresolved");
  const real = types.filter((t) => t !== "unresolved");
  const pkgs = o.packages ?? [];
  let pool = new Set(nodeIds);
  let rootId: string | undefined;
  const notes: string[] = [];
  if (o.from !== undefined) {
    rootId = o.from;
    if (!nodeIds.has(rootId)) return "none";
    if (ph.has(rootId) && !incl) return "none";
    const req = o.depth ?? 1;
    const depth = Math.min(req, 10);
    if (req > 10) notes.push(`Note: depth ${req} clamped to 10`);
    const adj = new Map<string, Set<string>>();
    for (const t of triples) {
      if (!nodeIds.has(t.source) || !nodeIds.has(t.target)) continue;
      for (const [x, y] of [[t.source, t.target], [t.target, t.source]]) {
        if (!adj.has(x)) adj.set(x, new Set());
        adj.get(x)!.add(y);
      }
    }
    pool = new Set([rootId]);
    let frontier = [rootId];
    for (let d = 0; d < depth && frontier.length > 0; d++) {
      const next: string[] = [];
      for (const x of frontier) {
        for (const y of adj.get(x) ?? []) {
          if (ph.has(y) && !incl) continue;
          if (!pool.has(y)) {
            pool.add(y);
            next.push(y);
          }
        }
      }
      frontier = next;
    }
  }
  const sel = new Set<string>();
  for (const r of rows) {
    if (!pool.has(r.id)) continue;
    if (pkgs.length > 0 && (r.package_id === null || !pkgs.includes(r.package_id))) continue;
    const isPh = ph.has(r.id);
    let pass: boolean;
    if (types.length === 0) pass = !isPh;
    else if (real.length === 0) pass = isPh;
    else pass = isPh ? incl : real.includes(r.type);
    if (pass) sel.add(r.id);
  }
  if (rootId !== undefined) sel.add(rootId);
  const et = o.edgeTypes ?? [];
  const kept: Array<{ source: string; target: string; type: string }> = [];
  let dangling = 0;
  let filtered = 0;
  for (const t of triples) {
    if (et.length > 0 && !et.includes(t.type)) continue;
    const s = sel.has(t.source);
    const g = sel.has(t.target);
    if (s && g) kept.push(t);
    else if (s !== g) {
      const other = s ? t.target : t.source;
      if (nodeIds.has(other)) filtered++;
      else dangling++;
    }
  }
  if (dangling + filtered > 0) notes.push(`Dropped edges: dangling=${dangling}, filtered=${filtered}`);
  const finalSet = new Set(sel);
  if (et.length > 0) {
    const touched = new Set<string>();
    for (const k of kept) {
      touched.add(k.source);
      touched.add(k.target);
    }
    for (const x of sel) if (x !== rootId && !touched.has(x)) finalSet.delete(x);
  }
  const nodes = [...finalSet].sort(byteCmp);
  const edges = kept
    .filter((k) => finalSet.has(k.source) && finalSet.has(k.target))
    .sort((a, b) => byteCmp(a.source, b.source) || byteCmp(a.target, b.target) || byteCmp(a.type, b.type))
    .map((k) => `${k.source}>${k.target}:${k.type}`);
  if (nodes.length === 0) notes.push(EMPTY);
  return { nodes, edges, notes };
}

function compare(label: string, o: ExportSelectOptions): void {
  const exp = expected(o);
  const got = selectExportGraph(db, o);
  if (exp === "none") {
    check(`${label} none`, got.kind === "none", got.kind);
    return;
  }
  if (got.kind !== "ok") {
    check(`${label} ok`, false, got.kind);
    return;
  }
  const gotNodes = got.graph.nodes.map((x) => x.id);
  const gotEdges = got.graph.edges.map((x) => `${x.source}>${x.target}:${x.type}`);
  check(`${label} nodes`, JSON.stringify(gotNodes) === JSON.stringify(exp.nodes), `${gotNodes.length} vs ${exp.nodes.length}`);
  check(`${label} edges`, JSON.stringify(gotEdges) === JSON.stringify(exp.edges), `${gotEdges.length} vs ${exp.edges.length}`);
  check(`${label} notes`, JSON.stringify(got.notes) === JSON.stringify(exp.notes), `${JSON.stringify(got.notes)} vs ${JSON.stringify(exp.notes)}`);
  check(`${label} no absolute file_path`, got.graph.nodes.every((x) => !x.file_path.startsWith("/")));
}

const pkgCount = new Map<string, number>();
for (const r of rows) if (r.package_id !== null) pkgCount.set(r.package_id, (pkgCount.get(r.package_id) ?? 0) + 1);
const P1 = [...pkgCount.entries()].sort((a, b) => b[1] - a[1])[0][0];

const noFrom: Array<[string, ExportSelectOptions]> = [
  ["{}", {}],
  ["pkg", { packages: [P1] }],
  ["pkg+nosuch", { packages: [P1, "nosuch"] }],
  ["fn", { nodeTypes: ["function"] }],
  ["fn,class", { nodeTypes: ["function", "class"] }],
  ["unresolved", { nodeTypes: ["unresolved"] }],
  ["fn,unresolved", { nodeTypes: ["function", "unresolved"] }],
  ["calls", { edgeTypes: ["calls"] }],
  ["imports", { edgeTypes: ["imports"] }],
  ["calls,contains", { edgeTypes: ["calls", "contains"] }],
  ["fn+calls", { nodeTypes: ["function"], edgeTypes: ["calls"] }],
  ["pkg+fn,unresolved+calls,imports", { packages: [P1], nodeTypes: ["function", "unresolved"], edgeTypes: ["calls", "imports"] }],
  ["widget", { nodeTypes: ["widget"] }],
  ["nosuchedge", { edgeTypes: ["nosuch"] }],
];
for (const [label, o] of noFrom) compare(`B ${label}`, o);

const deg = db
  .query(
    `SELECT id, COUNT(*) AS c FROM (SELECT source AS id FROM edges UNION ALL SELECT target AS id FROM edges) GROUP BY id HAVING c BETWEEN 3 AND 40 ORDER BY c DESC, id LIMIT 400`,
  )
  .all() as Array<{ id: string; c: number }>;
const roots = deg.filter((d) => nodeIds.has(d.id) && !ph.has(d.id)).filter((_, i) => i % 40 === 0).slice(0, 4);
const fileRoot = (db.query("SELECT id FROM nodes WHERE type = 'file' AND name = 'export-filter.ts'").all() as Array<{ id: string }>)[0]?.id;
if (fileRoot) roots.push({ id: fileRoot, c: 0 });
check("B precondition: roots found", roots.length >= 4, String(roots.length));
const phRoot = (db.query(`SELECT n.id FROM nodes n WHERE n.id IN (${placeholderSql}) LIMIT 1`).all() as Array<{ id: string }>)[0]?.id;

const filters: Array<[string, ExportSelectOptions]> = [
  ["", {}],
  ["fn", { nodeTypes: ["function"] }],
  ["calls", { edgeTypes: ["calls"] }],
  ["pkg+fn,unres", { packages: [P1], nodeTypes: ["function", "unresolved"] }],
];
for (const r of roots) {
  for (const depth of [undefined, 1, 2, 3, 10, 11]) {
    for (const [fl, f] of filters) compare(`B from ${r.id.slice(-30)} d=${depth} ${fl}`, { ...f, from: r.id, depth });
  }
}
if (phRoot) {
  compare("B placeholder root without unresolved", { from: phRoot });
  compare("B placeholder root with unresolved", { from: phRoot, nodeTypes: ["unresolved"], depth: 2 });
}
{
  // Monotonic closure.
  const r = roots[0].id;
  let prev = 0;
  let mono = true;
  for (const d of [1, 2, 3, 4, 5]) {
    const s = ok(selectExportGraph(db, { from: r, depth: d }));
    if (s.graph.nodes.length < prev) mono = false;
    prev = s.graph.nodes.length;
  }
  check("B closure grows with depth", mono);
  const a = ok(selectExportGraph(db, { from: r, depth: 10 }));
  const b = ok(selectExportGraph(db, { from: r, depth: 11 }));
  const c = ok(selectExportGraph(db, { from: r, depth: 500 }));
  check("B depth 11 and 500 equal depth 10 graph", JSON.stringify(a.graph) === JSON.stringify(b.graph) && JSON.stringify(a.graph) === JSON.stringify(c.graph));
  check("B depth 11 adds exactly one depth note", b.notes.filter((x) => /depth/i.test(x)).length === 1 && a.notes.filter((x) => /depth/i.test(x)).length === 0);
}
{
  // Resolution parity with resolveNode on real names.
  for (const q of ["main", "selectExportGraph", "export-filter.ts", "no-such-xyz", "%", "_", "/home/x/y.ts"]) {
    const r = resolveNode(db, q);
    const e = selectExportGraph(db, { from: q });
    const ex = r.kind === "single" ? (ph.has(r.node.id) ? "none" : "ok") : r.kind === "none" ? "none" : "ambiguous";
    check(`B resolve parity ${q}`, e.kind === ex, `${e.kind} vs ${ex} (resolveNode ${r.kind})`);
  }
}
db.close();
check("B live db sha256 unchanged", sha(liveDb) === beforeHash);
check("B live db mtime unchanged", statSync(liveDb).mtimeMs === beforeMtime);
const dir = liveDb.slice(0, liveDb.lastIndexOf("/"));
check("B no wal/shm/journal beside the databases", readdirSync(dir).filter((f) => /-(wal|shm|journal)$/.test(f)).length === 0);

console.log(`checks=${checks} failed=${failures.length}`);
for (const f of failures.slice(0, 25)) console.log(`FAIL ${f}`);
