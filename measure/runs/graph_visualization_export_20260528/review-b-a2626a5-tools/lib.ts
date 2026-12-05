// Probe helpers for review-b 1477a62. Imports product code by absolute path (no source copy).
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { mkdirSync, readFileSync, readdirSync, lstatSync, readlinkSync, unlinkSync } from "fs";
import { join } from "path";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";
import { setMeta } from "/home/daniebo/Desktop/repo-graph/graphing-tools/meta";

export const SCRATCH = "/home/daniebo/.cache/repo-graph-scratch/review-b-a2626a5";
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
      unlinkSync(path + suffix);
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

export function shaOf(text: string | Uint8Array): string {
  return createHash("sha256").update(text).digest("hex");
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
    return `${kind} mode=${(st.mode & 0o7777).toString(8)} nlink=${st.nlink}`;
  } catch (e) {
    return `ABSENT(${(e as NodeJS.ErrnoException).code})`;
  }
}

/** Sorted recursive listing, relative to base. */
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
    maxBuffer: 1 << 30,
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

/** Hostile strings used in several probes. */
export const HOSTILE: Record<string, string> = {
  scriptClose: '</script><script>window.__pwned=1;console.log("PWNED-NAME")</script>',
  scriptCloseUpper: "</SCRIPT ><script>window.__pwned=1</script>",
  scriptCloseTab: "</script\t><script>window.__pwned=1</script>",
  comment: "<!--<script>window.__pwned=1</script>",
  commentClose: "--><script>window.__pwned=1</script>",
  scriptOpen: "<script",
  cdata: "]]><script>window.__pwned=1</script>",
  img: "<img src=x onerror=\"window.__pwned2=1;console.log('PWNED-IMG')\">",
  svg: "<svg onload=\"window.__pwned3=1\">",
  title: "</title><script>window.__pwned=1</script>",
  style: "</style><script>window.__pwned=1</script>",
  textarea: "</textarea></noscript><script>window.__pwned=1</script>",
  ls: "a\u2028b\u2029c",
  quotes: "q\"q'q`q${window.__pwned=1}",
  backslash: "\\\\\\\"\\u003c/script>\\",
  bidi: "\u202ereverse\u2066iso\u2069",
  nul: "n\0ul",
  js: "javascript:window.__pwned=1",
  data: "data:text/html,<script>window.__pwned=1</script>",
  http: "http://evil.example/x?a=1",
  lone: "lone\ud800surrogate\udfff",
  amp: "&lt;&#60;&amp;",
  // extra for a2626a5: strings aimed at the new swatch style and node colour code. Relative URLs hit the loopback server.
  cssUrl: "x;background:url(/evil-css.png)",
  cssBreak: "red;}</style><img src=/evil-img.png onerror=window.__pwned2=1>",
  attrBreak: '"><img src=/evil-attr.png onerror="window.__pwned2=1">',
  cssImage: "red;background-image:url(/evil-bg.png);width:99999px",
  styleQuote: "x\"; background: url(/evil-q.png); \"",
};
