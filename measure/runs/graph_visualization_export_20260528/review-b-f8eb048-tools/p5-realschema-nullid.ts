// p5: which hostile rows can the REAL schema hold? (NULL id passes the TEXT PRIMARY KEY; NOT NULL columns block the rest.)
import { Database } from "bun:sqlite";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";
import { fill, makeDb, short } from "./lib";

const db = makeDb("p5.db");
const tries: Array<[string, string, unknown[]]> = [
  ["null id", "INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'function', 'a', '')", [null]],
  ["second null id", "INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'function', 'b', '')", [null]],
  ["integer id (affinity)", "INSERT INTO nodes (id, type, name, file_path) VALUES (?, 'function', 'c', '')", [5]],
  ["duplicate id", "INSERT INTO nodes (id, type, name, file_path) VALUES ('x', 'function', 'd', '')", []],
  ["duplicate id 2", "INSERT INTO nodes (id, type, name, file_path) VALUES ('x', 'function', 'e', '')", []],
  ["null file_path", "INSERT INTO nodes (id, type, name, file_path) VALUES ('y', 'function', 'f', NULL)", []],
  ["null edge source", "INSERT INTO edges (source, target, type, direction) VALUES (NULL, 'x', 'calls', 'f')", []],
  ["null edge type", "INSERT INTO edges (source, target, type, direction) VALUES ('x', 'x', NULL, 'f')", []],
  ["integer file_path (affinity)", "INSERT INTO nodes (id, type, name, file_path) VALUES ('z', 'function', 'g', 77)", []],
];
for (const [label, sql, params] of tries) {
  try {
    db.prepare(sql).run(...(params as any[]));
    console.log(label.padEnd(30), "accepted");
  } catch (e: any) {
    console.log(label.padEnd(30), "REJECTED:", short(String(e?.message), 80));
  }
}
const types = db.prepare("SELECT id, typeof(id) AS ti, typeof(file_path) AS tf FROM nodes").all();
console.log("stored:", JSON.stringify(types));
const ro = db;
try {
  const r = selectExportGraph(ro, {});
  console.log("select all:", r.kind === "ok" ? `ok nodes=${r.graph.nodes.length}` : r.kind);
} catch (e: any) {
  console.log("select all: THROW", e?.constructor?.name, short(String(e?.message), 100));
}
try {
  const r = selectExportGraph(ro, { from: "x", depth: 2 });
  console.log("select from x:", r.kind === "ok" ? `ok nodes=${r.graph.nodes.length}` : r.kind);
} catch (e: any) {
  console.log("select from x: THROW", e?.constructor?.name, short(String(e?.message), 100));
}
