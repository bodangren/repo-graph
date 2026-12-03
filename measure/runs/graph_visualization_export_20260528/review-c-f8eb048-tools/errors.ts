// Review C scratch: error model of selectExportGraph as the future CLI sees it.
// Usage: bun errors.ts <scratch-root>
import { Database } from "bun:sqlite";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";

const scratch = process.argv[2];
if (!scratch) throw new Error("scratch root argument required");
const dir = join(scratch, "errs");
rmSync(dir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });

function attempt(label: string, make: () => Database) {
  try {
    const db = make();
    const r = selectExportGraph(db, {});
    console.log(`${label}: returned kind=${r.kind}`);
    db.close();
  } catch (err) {
    const e = err as Error;
    console.log(`${label}: THREW ${e.constructor.name}: ${e.message}`);
  }
}

// 1. a file that is not a database
const junk = join(dir, "junk.db");
writeFileSync(junk, "this is not sqlite, it is plain text padding to be longer than a header".repeat(5));
attempt("not-a-database", () => new Database(junk, { readonly: true }));

// 2. an empty sqlite file without the schema
const bare = join(dir, "bare.db");
new Database(bare, { create: true }).close();
attempt("no-schema", () => new Database(bare, { readonly: true }));

// 3. a nodes table that lacks package_id (an old schema)
const old = join(dir, "old.db");
const o = new Database(old, { create: true });
o.exec("CREATE TABLE nodes (id TEXT PRIMARY KEY, type TEXT, name TEXT, file_path TEXT, tags TEXT); CREATE TABLE edges (id INTEGER PRIMARY KEY, source TEXT, target TEXT, type TEXT);");
o.close();
attempt("old-schema-no-package_id", () => new Database(old, { readonly: true }));

// 4. a NULL file_path or a NULL name column (the engine types them as string)
const nulls = join(dir, "nulls.db");
const n = new Database(nulls, { create: true });
n.exec(`CREATE TABLE nodes (id TEXT PRIMARY KEY, type TEXT NOT NULL, name TEXT NOT NULL, file_path TEXT, package_id TEXT, tags TEXT);
        CREATE TABLE edges (id INTEGER PRIMARY KEY, source TEXT, target TEXT, type TEXT);
        INSERT INTO nodes VALUES ('x','function','x',NULL,NULL,NULL);`);
n.close();
const nd = new Database(nulls, { readonly: true });
try {
  const r = selectExportGraph(nd, {});
  console.log("null-file_path:", r.kind === "ok" ? JSON.stringify(r.graph.nodes) : r.kind);
} catch (err) {
  console.log("null-file_path: THREW", (err as Error).message);
}
nd.close();
