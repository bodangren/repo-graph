// p7: prototype-key ids, and a concurrent writer between the nodes read and the edges read.
import { Database } from "bun:sqlite";
import { join } from "path";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { ROOT, SCRATCH, fill, makeDb, sha, short } from "./lib";

// A: ids and types that collide with Object.prototype keys
{
  const db = makeDb("p7a.db");
  const keys = ["__proto__", "constructor", "toString", "hasOwnProperty", "valueOf", "__defineGetter__"];
  fill(
    db,
    keys.map((k) => ({ id: k, type: k, name: k, file_path: `${ROOT}/${k}.ts`, package_id: k })),
    keys.slice(1).map((k) => ({ source: "__proto__", target: k, type: k })),
  );
  const r = selectExportGraph(db, { packages: keys, nodeTypes: keys, edgeTypes: keys });
  console.log("proto keys all filters:", r.kind === "ok" ? `nodes=${r.graph.nodes.length} edges=${r.graph.edges.length}` : r.kind);
  const f = selectExportGraph(db, { from: "__proto__", depth: 3 });
  console.log("proto keys from __proto__:", f.kind === "ok" ? `nodes=${f.graph.nodes.length} edges=${f.graph.edges.length} polluted=${({} as any).polluted}` : f.kind);
  const f2 = selectExportGraph(db, { from: "constructor" });
  console.log("proto keys from constructor:", f2.kind === "ok" ? `nodes=${f2.graph.nodes.length}` : f2.kind);
  db.close();
}

// B: concurrent writer between the two full-table reads (journal mode DELETE, the default)
{
  const db0 = makeDb("p7b.db");
  fill(
    db0,
    [
      { id: "a", type: "function", name: "a", file_path: `${ROOT}/a.ts`, package_id: "p" },
      { id: "b", type: "function", name: "b", file_path: `${ROOT}/b.ts`, package_id: "p" },
      { id: "c", type: "function", name: "c", file_path: `${ROOT}/c.ts`, package_id: "p" },
    ],
    [
      { source: "a", target: "b", type: "calls" },
      { source: "b", target: "c", type: "calls" },
    ],
  );
  const mode = db0.prepare("PRAGMA journal_mode").get() as { journal_mode: string };
  db0.close();
  const path = join(SCRATCH, "p7b.db");
  const before = sha(path);
  const ro = new Database(path, { readonly: true });
  const orig = ro.prepare.bind(ro);
  let committed = false;
  (ro as any).prepare = (sql: string) => {
    const stmt: any = (orig as any)(sql);
    if (sql.startsWith("SELECT id, type, name, file_path, package_id, tags FROM nodes")) {
      const all = stmt.all.bind(stmt);
      stmt.all = (...a: unknown[]) => {
        const rows = all(...a);
        if (!committed) {
          committed = true;
          const w = new Database(path);
          // writer: drop node c and its edge, add node d with an edge b->d, add an edge a->c' to an unknown node
          w.exec("BEGIN");
          w.exec("DELETE FROM nodes WHERE id = 'c'");
          w.exec("DELETE FROM edges WHERE target = 'c'");
          w.exec("INSERT INTO nodes (id, type, name, file_path, package_id) VALUES ('d','function','d','" + ROOT + "/d.ts','p')");
          w.exec("INSERT INTO edges (source, target, type, direction) VALUES ('b','d','calls','forward')");
          w.exec("COMMIT");
          w.close();
        }
        return rows;
      };
    }
    return stmt;
  };
  try {
    const r = selectExportGraph(ro, {});
    console.log(
      `concurrent writer (journal_mode=${mode.journal_mode}):`,
      r.kind === "ok"
        ? `nodes=${r.graph.nodes.map((n) => n.id)} edges=${r.graph.edges.map((e) => e.source + ">" + e.target)} notes=${short(r.notes, 80)}`
        : r.kind,
    );
    if (r.kind === "ok") {
      const ids = new Set(r.graph.nodes.map((n) => n.id));
      console.log("every kept edge has both endpoints in nodes:", r.graph.edges.every((e) => ids.has(e.source) && ids.has(e.target)));
    }
  } catch (e: any) {
    console.log("concurrent writer: THROW", e?.constructor?.name, short(String(e?.message), 100));
  }
  ro.close();
  console.log("(the writer changed the DB on purpose; sha before/after differ:", sha(path) !== before, ")");
}
