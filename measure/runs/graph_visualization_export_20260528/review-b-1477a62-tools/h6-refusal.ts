// h6: --output refusal and write matrix. Variants: dot-old (1d63224 export-dot), dot-new, html-new.
// Each variant runs every case in its own sandbox; results are compared after the sandbox path is replaced by <R>.
import { chmodSync, linkSync, mkdirSync, readFileSync, statSync, symlinkSync, writeFileSync, utimesSync } from "fs";
import { join } from "path";
import { SCRATCH, describe, sha, show, smallDb, tree, TMP } from "./lib";

const NEW_CLI = "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts";
const OLD_CLI = join(SCRATCH, "old/graphing-tools/repo-graph.ts");
const variants: Array<{ name: string; cli: string; verb: string }> = [
  { name: "dot-old", cli: OLD_CLI, verb: "export-dot" },
  { name: "dot-new", cli: NEW_CLI, verb: "export-dot" },
  { name: "html-new", cli: NEW_CLI, verb: "export-html" },
];

interface Ctx {
  root: string;
  db: string;
}
type Case = { name: string; setup: (c: Ctx) => string[] | { args: string[]; umask?: number; uid?: never } };
const cases: Case[] = [
  { name: "01-same-abs", setup: (c) => ["-o", c.db] },
  { name: "02-same-rel", setup: () => ["-o", "db.sqlite"] },
  { name: "03-dotdot", setup: () => ["-o", "./x/../db.sqlite"] },
  { name: "04-trailing-slash", setup: (c) => ["-o", c.db + "/"] },
  { name: "05-symlink-to-db", setup: (c) => { symlinkSync(c.db, join(c.root, "lnk.db")); return ["-o", join(c.root, "lnk.db")]; } },
  { name: "06-db-as-symlink", setup: (c) => { symlinkSync(c.db, join(c.root, "lnk.db")); return ["__DB__", join(c.root, "lnk.db"), "-o", c.db]; } },
  { name: "07-parent-symlink", setup: (c) => { symlinkSync(c.root, join(c.root, "up")); return ["-o", join(c.root, "up", "db.sqlite")]; } },
  { name: "08-directory", setup: (c) => { mkdirSync(join(c.root, "adir")); return ["-o", join(c.root, "adir")]; } },
  { name: "09-symlink-to-dir", setup: (c) => { mkdirSync(join(c.root, "adir")); symlinkSync(join(c.root, "adir"), join(c.root, "ldir")); return ["-o", join(c.root, "ldir")]; } },
  { name: "10-fifo", setup: (c) => { Bun.spawnSync(["mkfifo", join(c.root, "fifo")]); return ["-o", join(c.root, "fifo")]; } },
  { name: "11-dangling-link", setup: (c) => { symlinkSync(join(c.root, "nowhere"), join(c.root, "dang")); return ["-o", join(c.root, "dang")]; } },
  { name: "12-link-to-victim", setup: (c) => { writeFileSync(join(c.root, "victim"), "VICTIM"); symlinkSync(join(c.root, "victim"), join(c.root, "lv")); return ["-o", join(c.root, "lv")]; } },
  { name: "13-mode-0400", setup: (c) => { writeFileSync(join(c.root, "ro.out"), "OLD"); chmodSync(join(c.root, "ro.out"), 0o400); return ["-o", join(c.root, "ro.out")]; } },
  { name: "14-readonly-folder", setup: (c) => { mkdirSync(join(c.root, "rof")); chmodSync(join(c.root, "rof"), 0o555); return ["-o", join(c.root, "rof", "o.out")]; } },
  { name: "15-dev-null", setup: () => ["-o", "/dev/null"] },
  { name: "16-dev-stdout", setup: () => ["-o", "/dev/stdout"] },
  { name: "17-hardlink-db", setup: (c) => { linkSync(c.db, join(c.root, "hard.db")); return ["-o", join(c.root, "hard.db")]; } },
  { name: "18-journal", setup: (c) => ["-o", c.db + "-journal"] },
  { name: "19-wal", setup: (c) => ["-o", c.db + "-wal"] },
  { name: "20-newline-path", setup: (c) => ["-o", join(c.root, "fake\nWrote x: 1 nodes, 0 edges")] },
  { name: "21-nested-new", setup: (c) => ["-o", join(c.root, "n1/n2/n3/out.html")] },
  { name: "22-umask077", setup: (c) => ({ args: ["-o", join(c.root, "m1/m2/out.html")], umask: 0o077 }) },
  { name: "23-umask000", setup: (c) => ({ args: ["-o", join(c.root, "z1/z2/out.html")], umask: 0o000 }) },
  { name: "24-through-file", setup: (c) => { writeFileSync(join(c.root, "afile"), "F"); return ["-o", join(c.root, "afile", "sub", "o.out")]; } },
  { name: "25-longname-rename-fail", setup: (c) => ["-o", join(c.root, "L".repeat(256))] },
  { name: "26-overwrite-existing", setup: (c) => { writeFileSync(join(c.root, "o.out"), "JUNK"); return ["-o", join(c.root, "o.out")]; } },
  { name: "27-stdout-no-o", setup: () => [] },
  { name: "28-existing-0600", setup: (c) => { writeFileSync(join(c.root, "k.out"), "OLD"); chmodSync(join(c.root, "k.out"), 0o600); return ["-o", join(c.root, "k.out")]; } },
];

function norm(s: string, root: string): string {
  return s.split(root).join("<R>");
}

const RUN = "run-" + Date.now();
const all: Record<string, Record<string, Record<string, unknown>>> = {};
for (const v of variants) {
  all[v.name] = {};
  for (const c of cases) {
    const root = join(SCRATCH, "h6", RUN, v.name, c.name);
    mkdirSync(root, { recursive: true });
    const db = join(root, "db.sqlite");
    smallDb(db);
    const setup = c.setup({ root, db });
    const args = Array.isArray(setup) ? setup : setup.args;
    const mask = Array.isArray(setup) ? 0o022 : setup.umask ?? 0o022;
    let dbArg = db;
    const full = [v.verb, dbArg];
    for (let i = 0; i < args.length; i++) {
      if (args[i] === "__DB__") { full[1] = args[i + 1]!; i++; } else full.push(args[i]!);
    }
    const dbSha = sha(db);
    const dbMtime = statSync(db).mtimeMs;
    const t0 = performance.now();
    const shellCmd = `umask ${mask.toString(8).padStart(3, "0")}; exec bun ${JSON.stringify(v.cli)} ${full.map((a) => "'" + a.replaceAll("'", "'\\''") + "'").join(" ")}`;
    const p = Bun.spawnSync(["bash", "-c", shellCmd], {
      cwd: root,
      env: { ...process.env, TMPDIR: TMP },
      stdout: "pipe",
      stderr: "pipe",
      timeout: 30000,
      killSignal: "SIGKILL",
    } as never);
    const ms = Math.round(performance.now() - t0);
    const stdout = p.stdout.toString();
    const stderr = p.stderr.toString();
    const after = tree(root).map((l) => norm(l, root));
    const rec: Record<string, unknown> = {
      exit: p.exitCode,
      stdoutBytes: stdout.length,
      stderr: norm(stderr, root),
      dbHashEqual: sha(db) === dbSha,
      dbMtimeEqual: statSync(db).mtimeMs === dbMtime,
      tree: after,
      ms,
    };
    if (c.name === "12-link-to-victim") rec.victim = readFileSync(join(root, "victim"), "utf8");
    if (c.name === "10-fifo") rec.fifoAfter = describe(join(root, "fifo"));
    if (c.name === "15-dev-null") rec.devNull = describe("/dev/null");
    all[v.name]![c.name] = rec;
    // restore perms so the folder can be listed later
    try { chmodSync(join(root, "rof"), 0o755); } catch {}
  }
}

// Compare
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const normSizes = (t: string[]) => t.map((l) => l.replace(/file\(\d+\)/, "file(*)"));
const summary: Array<Record<string, unknown>> = [];
for (const c of cases) {
  const o = all["dot-old"]![c.name]!;
  const n = all["dot-new"]![c.name]!;
  const h = all["html-new"]![c.name]!;
  const dotSame = same({ ...o, ms: 0 }, { ...n, ms: 0 });
  const stripWrote = (s: unknown) => String(s);
  const htmlLike = same(
    { exit: h.exit, stdoutBytesZero: h.stdoutBytes === 0, stderr: stripWrote(h.stderr), tree: normSizes(h.tree as string[]), dbHashEqual: h.dbHashEqual, dbMtimeEqual: h.dbMtimeEqual },
    { exit: n.exit, stdoutBytesZero: n.stdoutBytes === 0, stderr: stripWrote(n.stderr), tree: normSizes(n.tree as string[]), dbHashEqual: n.dbHashEqual, dbMtimeEqual: n.dbMtimeEqual },
  );
  summary.push({
    case: c.name,
    dotOldVsNewIdentical: dotSame,
    htmlMatchesDotNew: htmlLike,
    htmlExit: h.exit,
    htmlStderr: show(String(h.stderr), 200),
    htmlStdoutBytes: h.stdoutBytes,
    dbHashEqual: h.dbHashEqual,
    dbMtimeEqual: h.dbMtimeEqual,
    treeCount: (h.tree as string[]).length,
  });
}
writeFileSync(join(SCRATCH, "h6-full.json"), JSON.stringify(all, null, 1));
console.log(JSON.stringify(summary, null, 1));
