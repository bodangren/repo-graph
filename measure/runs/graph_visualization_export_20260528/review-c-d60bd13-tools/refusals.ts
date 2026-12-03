// Review C scratch: --output refusal and write-failure rows against the real process.
// Usage: bun refusals.ts <scratch-root>
import { join, basename, dirname } from "node:path";
import { mkdirSync, symlinkSync, writeFileSync, rmSync, readdirSync, chmodSync } from "node:fs";
import { createHash as ch } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

const S = process.argv[2]!;
const db = join(S, "repo.db");
const cwd = join(S, "cwd");
const sandbox = join(S, "refusals");
rmSync(sandbox, { recursive: true, force: true });
mkdirSync(sandbox, { recursive: true });
const sha = () => ch("sha256").update(readFileSync(db)).digest("hex").slice(0, 16) + "@" + statSync(db).mtimeMs;
const h0 = sha();

function run(label: string, args: string[], runCwd = cwd) {
  const r = Bun.spawnSync(["bun", "/home/daniebo/Desktop/repo-graph/graphing-tools/repo-graph.ts", "export-dot", ...args], {
    cwd: runCwd,
    env: { ...process.env, TMPDIR: join(S, "tmp") },
  });
  console.log(`${label}\n  args: ${args.map((a) => JSON.stringify(a)).join(" ")}\n  exit=${r.exitCode} stdout=${r.stdout.length}B\n  stderr: ${r.stderr.toString().trim().split("\n").join("\n          ")}`);
}

const dbName = basename(db);
const dbDir = dirname(db);
run("-o <db>", [db, "-o", db]);
run("-o <dbdir>/./<dbname>", [db, "-o", `${dbDir}/./${dbName}`]);
run("-o <dbdir>/../<dbdirname>/<dbname>", [db, "-o", `${dbDir}/../${basename(dbDir)}/${dbName}`]);
const link = join(sandbox, "link.dot");
symlinkSync(db, link);
run("-o symlink-to-db", [db, "-o", link]);
run("-o relative path that resolves to db", [db, "-o", `../${dbName}`]);
const d = join(sandbox, "adir");
mkdirSync(d);
run("-o existing directory", [db, "-o", d]);
run("-o existing directory with trailing slash", [db, "-o", d + "/"]);
run("-o trailing slash on missing path", [db, "-o", join(sandbox, "newdir") + "/"]);
console.log("  newdir exists afterwards:", readdirSync(sandbox).includes("newdir"));
// write failures
const file = join(sandbox, "afile");
writeFileSync(file, "x");
run("write failure: parent is a regular file", [db, "-o", join(file, "child.dot")]);
const ro = join(sandbox, "ro");
mkdirSync(ro);
chmodSync(ro, 0o555);
run("write failure: read-only parent", [db, "-o", join(ro, "out.dot")]);
chmodSync(ro, 0o755);
console.log("  sandbox listing:", readdirSync(sandbox).join(","), "| ro listing:", readdirSync(ro).join(",") || "(empty)");
run("-o empty-ish: dot only", [db, "-o", "."]);
console.log("db unchanged:", sha() === h0);
console.log("cwd listing:", readdirSync(cwd).join(","));
