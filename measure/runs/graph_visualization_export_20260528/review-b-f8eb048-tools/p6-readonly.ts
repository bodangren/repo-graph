// p6: engine syscall window between two marker stats. usage: bun p6-readonly.ts <db> <mode>
import { Database } from "bun:sqlite";
import { existsSync } from "fs";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";

const [dbPath, mode] = process.argv.slice(2);
const db = new Database(dbPath, { readonly: true });
existsSync("/rg-marker-begin");
const opts =
  mode === "from"
    ? { from: "n0", depth: 10 }
    : mode === "filters"
      ? { packages: ["p1", "p2"], nodeTypes: ["function", "unresolved"], edgeTypes: ["calls"] }
      : mode === "ambiguous"
        ? { from: "name" }
        : {};
const r = selectExportGraph(db, opts);
existsSync("/rg-marker-end");
console.log(mode, r.kind, r.kind === "ok" ? `${r.graph.nodes.length} nodes ${r.graph.edges.length} edges` : "");
db.close();
