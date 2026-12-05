// Review A Phase 3: export-dot at HEAD (scratch copy) against 1d63224 (scratch old) in real processes.
// Compares exit code, stdout bytes, stderr bytes, and -o file bytes. Writes only under the scratch folder.
import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, statSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1477a62";
const W = join(S, "dotcmp");
const DB = join(S, "repo.db");
const HEAD_CLI = join(S, "copy/graphing-tools/repo-graph.ts");
const OLD_CLI = join(S, "old/graphing-tools/repo-graph.ts");
rmSync(W, { recursive: true, force: true });
mkdirSync(W, { recursive: true });

const db = new Database(DB, { readonly: true });
const id = (name: string, type = "function") =>
  (db.query("select id from nodes where name = ? and type = ? order by id limit 1").get(name, type) as { id: string }).id;
const ids = { exportDot: id("exportDot"), main: id("main"), resolveNode: id("resolveNode"), scanProject: id("scanProject") };
db.close();

function run(cli: string, args: string[]) {
  const r = Bun.spawnSync([process.execPath, cli, ...args], { cwd: W, env: { ...process.env, TMPDIR: join(S, "tmp") }, stdout: "pipe", stderr: "pipe" });
  return { code: r.exitCode, out: Buffer.from(r.stdout), err: Buffer.from(r.stderr) };
}

const stdoutSets: string[][] = [
  [], ["--package", "repo-graph"], ["--node-type", "function"], ["--node-type", "unresolved"],
  ["--node-type", "function", "--node-type", "unresolved"], ["--edge-type", "calls"], ["--package", "repo-graph", "--edge-type", "calls"],
  ["--from", ids.exportDot], ["--from", ids.exportDot, "--depth", "2"], ["--from", ids.exportDot, "--depth", "3"],
  ["--from", ids.resolveNode, "--depth", "2", "--edge-type", "calls"], ["--from", ids.scanProject, "--depth", "11"],
  ["--from", "nosuchthing_zz"], ["--from", "main"], ["--node-type", "widget"], ["--edge-type", "imports", "--node-type", "file"],
  ["--depth", "2"], ["--bogus"], ["--output", ""], ["--title", "x"],
];
let failures = 0;
let compared = 0;
for (const opts of stdoutSets) {
  const a = run(HEAD_CLI, ["export-dot", DB, ...opts]);
  const b = run(OLD_CLI, ["export-dot", DB, ...opts]);
  compared++;
  const same = a.code === b.code && a.out.equals(b.out) && a.err.equals(b.err);
  if (!same) { failures++; console.log(`DIFF stdout set ${JSON.stringify(opts)}: exit ${a.code}/${b.code} out ${a.out.length}/${b.out.length} err ${JSON.stringify(a.err.toString().slice(0, 200))} vs ${JSON.stringify(b.err.toString().slice(0, 200))}`); }
  else console.log(`same exit=${a.code} out=${a.out.length}B err=${a.err.length}B ${JSON.stringify(opts).slice(0, 90)}`);
}

// -o rows: same absolute target for both runs; compare exit, stderr, and file bytes.
mkdirSync(join(W, "adir"), { recursive: true });
writeFileSync(join(W, "regular"), "x");
symlinkSync(DB, join(W, "link.db"));
const outRows: Array<{ name: string; args: string[]; target?: string }> = [
  { name: "nested new file", args: ["export-dot", DB, "-o", "n/m/out.dot"], target: join(W, "n/m/out.dot") },
  { name: "overwrite", args: ["export-dot", DB, "--package", "repo-graph", "-o", "n/m/out.dot"], target: join(W, "n/m/out.dot") },
  { name: "db path", args: ["export-dot", DB, "-o", DB] },
  { name: "db alias", args: ["export-dot", DB, "-o", join(S, "tmp", "..", "repo.db")] },
  { name: "db dot alias", args: ["export-dot", DB, "-o", join(S, ".", "repo.db")] },
  { name: "symlink to db", args: ["export-dot", DB, "-o", "link.db"] },
  { name: "db given as symlink", args: ["export-dot", join(W, "link.db"), "-o", DB] },
  { name: "directory", args: ["export-dot", DB, "-o", "adir"] },
  { name: "directory slash", args: ["export-dot", DB, "-o", join(W, "adir") + "/"] },
  { name: "missing db", args: ["export-dot", "absent/missing.db", "-o", "x.dot"] },
  { name: "parent is a file", args: ["export-dot", DB, "-o", "regular/x.dot"] },
];
const dbBefore = { sha: new Bun.CryptoHasher("sha256").update(readFileSync(DB)).digest("hex"), mtime: statSync(DB).mtimeMs };
for (const row of outRows) {
  const results = [HEAD_CLI, OLD_CLI].map((cli) => {
    if (row.target) rmSync(row.target, { force: true });
    const r = run(cli, row.args);
    const file = row.target && existsSync(row.target) ? readFileSync(row.target) : Buffer.alloc(0);
    return { ...r, file };
  });
  const [a, b] = results as [typeof results[0], typeof results[0]];
  compared++;
  const errA = a.err.toString().replace(/\.repo-graph-[0-9a-f-]+\.tmp/g, "<tmp>");
  const errB = b.err.toString().replace(/\.repo-graph-[0-9a-f-]+\.tmp/g, "<tmp>");
  const same = a.code === b.code && a.out.equals(b.out) && errA === errB && a.file.equals(b.file);
  if (!same) { failures++; console.log(`DIFF -o ${row.name}: exit ${a.code}/${b.code} ${JSON.stringify(errA.slice(0, 300))} vs ${JSON.stringify(errB.slice(0, 300))} file ${a.file.length}/${b.file.length}`); }
  else console.log(`same -o ${row.name}: exit=${a.code} file=${a.file.length}B stderr=${JSON.stringify(errA.trim().split("\n").at(-1)?.slice(0, 140))}`);
}
const dbAfter = { sha: new Bun.CryptoHasher("sha256").update(readFileSync(DB)).digest("hex"), mtime: statSync(DB).mtimeMs };
const strays = ["-wal", "-shm", "-journal"].filter((s) => existsSync(DB + s));
console.log(`compared ${compared} failures ${failures}; db unchanged: ${dbBefore.sha === dbAfter.sha && dbBefore.mtime === dbAfter.mtime}; stray db files: ${strays.length}; absent dir made: ${existsSync(join(W, "absent"))}`);
