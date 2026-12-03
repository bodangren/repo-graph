// Probe helpers for review-b d60bd13. Imports product code by absolute path (no source copy).
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { mkdirSync, readFileSync, readdirSync, lstatSync, readlinkSync, existsSync, statSync } from "fs";
import { join } from "path";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";
import { setMeta } from "/home/daniebo/Desktop/repo-graph/graphing-tools/meta";

export const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-b-d60bd13";
export const TMP = join(SCRATCH, "tmp");
export const CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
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

/** Create a DB with the real schema at an absolute path. */
export function makeDbAt(path: string, root: string | null = ROOT): Database {
  mkdirSync(join(path, ".."), { recursive: true });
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

/** Small DB with a few benign nodes and edges. */
export function smallDb(path: string): void {
  const db = makeDbAt(path);
  fill(
    db,
    [
      { id: "file:/rg-probe/a.ts", type: "file", name: "a.ts", file_path: "/rg-probe/a.ts", package_id: "root" },
      { id: "function:/rg-probe/a.ts:alpha", type: "function", name: "alpha", file_path: "/rg-probe/a.ts", package_id: "root" },
      { id: "function:/rg-probe/a.ts:beta", type: "function", name: "beta", file_path: "/rg-probe/a.ts", package_id: "root" },
    ],
    [
      { source: "file:/rg-probe/a.ts", target: "function:/rg-probe/a.ts:alpha", type: "contains" },
      { source: "function:/rg-probe/a.ts:alpha", target: "function:/rg-probe/a.ts:beta", type: "calls" },
    ],
  );
  db.close();
}

export function sha(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

/** Describe a path without following links. */
export function describe(path: string): string {
  try {
    const st = lstatSync(path);
    const kind = st.isSymbolicLink()
      ? `symlink->${readlinkSync(path)}`
      : st.isDirectory()
        ? "dir"
        : st.isFile()
          ? `file(${st.size})`
          : st.isFIFO()
            ? "fifo"
            : st.isCharacterDevice()
              ? "chardev"
              : "other";
    return `${kind} mode=${(st.mode & 0o7777).toString(8)} nlink=${st.nlink} ino=${st.ino}`;
  } catch (e) {
    return `ABSENT(${(e as NodeJS.ErrnoException).code})`;
  }
}

/** Sorted recursive listing with mode, relative to base. */
export function tree(base: string, rel = ""): string[] {
  const out: string[] = [];
  let names: string[] = [];
  try {
    names = readdirSync(join(base, rel)).sort();
  } catch {
    return out;
  }
  for (const n of names) {
    const r = rel ? `${rel}/${n}` : n;
    out.push(`${r} :: ${describe(join(base, r))}`);
    try {
      if (lstatSync(join(base, r)).isDirectory()) out.push(...tree(base, r));
    } catch {}
  }
  return out;
}

export interface RunResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  ms: number;
}

/** Run the CLI as a subprocess with its own TMPDIR. */
export function runCli(args: string[], cwd: string, opts: { timeoutMs?: number; env?: Record<string, string> } = {}): RunResult {
  const t0 = performance.now();
  const p = Bun.spawnSync(["bun", CLI, ...args], {
    cwd,
    env: { ...process.env, TMPDIR: TMP, ...(opts.env ?? {}) },
    stdout: "pipe",
    stderr: "pipe",
    timeout: opts.timeoutMs ?? 30000,
    killSignal: "SIGKILL",
  } as never);
  return {
    code: p.exitCode,
    signal: (p as { signalCode?: string }).signalCode ?? null,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    ms: Math.round(performance.now() - t0),
  };
}

export function show(s: string, n = 300): string {
  const j = JSON.stringify(s);
  return j.length > n ? j.slice(0, n) + `…(${j.length})` : j;
}

export { existsSync, statSync };
