// Probe helpers for review-b-f8eb048. Imports the engine by absolute path (no source copy).
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { mkdirSync, readFileSync, readdirSync, statSync } from "fs";
import { join } from "path";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";
import { setMeta } from "/home/daniebo/Desktop/repo-graph/graphing-tools/meta";

export const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-b-f8eb048";
export const ROOT = "/rg-probe";

export interface NodeSpec {
  id: string;
  type: string;
  name: string;
  file_path?: string;
  package_id?: string | null;
  tags?: string | null;
}
export interface EdgeSpec {
  source: string;
  target: string;
  type: string;
}

/** Create a DB with the real schema in the scratch dir. */
export function makeDb(file: string, root: string | null = ROOT): Database {
  mkdirSync(SCRATCH, { recursive: true });
  const path = join(SCRATCH, file);
  for (const suffix of ["", "-wal", "-shm", "-journal"]) {
    try {
      require("fs").unlinkSync(path + suffix);
    } catch {}
  }
  const db = new Database(path);
  createSchema(db);
  if (root !== null) setMeta(db, "project_root", root);
  return db;
}

export function fill(db: Database, nodes: NodeSpec[], edges: EdgeSpec[]): void {
  const n = db.prepare(
    "INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, ?, ?, ?, ?, ?)",
  );
  const e = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, 'forward')");
  db.transaction(() => {
    for (const x of nodes) n.run(x.id, x.type, x.name, x.file_path ?? "", x.package_id ?? null, x.tags ?? null);
    for (const x of edges) e.run(x.source, x.target, x.type);
  })();
}

export function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export function dirListing(dir: string): string {
  return readdirSync(dir)
    .sort()
    .map((f) => `${f}:${statSync(join(dir, f)).size}:${statSync(join(dir, f)).mtimeMs}`)
    .join("|");
}

export function rssMb(): number {
  return Math.round(process.memoryUsage().rss / 1048576);
}

/** Count db.prepare calls. */
export function countPrepares(db: Database): { count: () => number; sqls: string[] } {
  const sqls: string[] = [];
  const orig = db.prepare.bind(db);
  (db as any).prepare = (sql: string, ...rest: unknown[]) => {
    sqls.push(sql);
    return (orig as any)(sql, ...rest);
  };
  return { count: () => sqls.length, sqls };
}

export function short(v: unknown, n = 160): string {
  const s = typeof v === "string" ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + `…(${s.length})` : s;
}
