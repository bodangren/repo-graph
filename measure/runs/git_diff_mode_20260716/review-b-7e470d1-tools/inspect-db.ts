// Print schema and sample rows of a scanned DB (read-only).
import { Database } from "bun:sqlite";
const db = new Database(process.argv[2]!, { readonly: true });
for (const r of db.prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('table','index') AND name NOT LIKE 'sqlite_%'").all() as any[]) console.log(r.name, "::", (r.sql ?? "").replace(/\s+/g, " ").slice(0, 400));
console.log("nodes", JSON.stringify(db.prepare("SELECT id, type, name, file_path, package_id FROM nodes LIMIT 8").all()));
console.log("edges", JSON.stringify(db.prepare("SELECT * FROM edges LIMIT 6").all()));
console.log("files", JSON.stringify(db.prepare("SELECT * FROM files LIMIT 3").all()));
console.log("meta", JSON.stringify(db.prepare("SELECT key, substr(value,1,120) AS v FROM meta").all()));
