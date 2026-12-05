/**
 * Review B round 3: --output path rules and write semantics probe.
 *
 * Usage: bun o2-output.ts <workDir>
 * Creates a tiny DB, runs the real CLI, reports exit codes and messages.
 */
import { Database } from "bun:sqlite";
import { createSchema } from "/home/daniebo/Desktop/repo-graph/graphing-tools/schema";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "fs";
import { join, resolve } from "path";

const work = process.argv[2] ?? "/home/daniebo/.cache/repo-graph-scratch/review-b-e4738e1/tmp/output";
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const dbPath = join(work, "graph.db");
const db = new Database(dbPath);
createSchema(db);
const insertNode = db.prepare("INSERT INTO nodes (id, type, name, file_path, package_id) VALUES (?, ?, ?, ?, ?)");
insertNode.run("function:/a.ts:alpha", "function", "alpha", "/a.ts", "root");
insertNode.run("function:/a.ts:beta", "function", "beta", "/a.ts", "root");
insertNode.run("file:/a.ts", "file", "a.ts", "/a.ts", "root");
const insertEdge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, ?)");
insertEdge.run("function:/a.ts:alpha", "function:/a.ts:beta", "calls", "forward");
insertEdge.run("file:/a.ts", "function:/a.ts:alpha", "contains", "forward");
db.close();

const repo = "/home/daniebo/Desktop/repo-graph";
function run(args: string[], cwd = work) {
  const proc = Bun.spawnSync(["bun", join(repo, "graphing-tools/repo-graph.ts"), ...args], {
    cwd,
    env: { ...process.env, TMPDIR: "/home/daniebo/.cache/repo-graph-scratch/review-b-e4738e1/tmp" },
  });
  return {
    exitCode: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

const results: Array<Record<string, unknown>> = [];
const record = (name: string, extra: Record<string, unknown>) => results.push({ name, ...extra });

// Baseline stdout document.
const baseline = run(["export-html", dbPath]);
record("stdout", {
  exitCode: baseline.exitCode,
  stdoutNewline: baseline.stdout.endsWith("\n"),
  docBytes: Buffer.byteLength(baseline.stdout, "utf8"),
  stderrEmpty: baseline.stderr.trim() === "",
});
const document = baseline.stdout.endsWith("\n") ? baseline.stdout.slice(0, -1) : baseline.stdout;

// Five refusals.
const dbDir = work;
const dbBase = "graph.db";
const link = join(work, "link.db");
symlinkSync(dbPath, link);
const sub = join(work, "sub");
mkdirSync(sub, { recursive: true });
const refusals: Array<{ name: string; target: string; expect: string }> = [
  { name: "database path", target: dbPath, expect: "database file" },
  { name: "dot alias", target: join(dbDir, ".", dbBase), expect: "database file" },
  { name: "dotdot alias", target: join(dbDir, "..", dbDir.split("/").pop()!, dbBase), expect: "database file" },
  { name: "symlink", target: link, expect: "database file" },
  { name: "directory", target: sub, expect: "directory" },
];
for (const row of refusals) {
  const before = readdirSync(work).sort();
  const got = run(["export-html", dbPath, "--output", row.target]);
  const line = got.stderr.trim().split("\n").pop() ?? "";
  record(`refusal:${row.name}`, {
    exitCode: got.exitCode,
    stdoutEmpty: got.stdout.trim() === "",
    line,
    refusedText: line === `Refused --output ${resolve(row.target)}: it is the ${row.expect}.`,
    listingUnchanged: JSON.stringify(readdirSync(work).sort()) === JSON.stringify(before),
  });
}

// Overwrite an existing file, and confirm the file holds the document exactly.
const target = join(work, "out", "page.html");
mkdirSync(join(work, "out"), { recursive: true });
writeFileSync(target, "junk");
const overwrite = run(["export-html", dbPath, "-o", target]);
const afterBytes = readFileSync(target, "utf8");
record("overwrite-existing", {
  exitCode: overwrite.exitCode,
  equalsStdoutDocument: afterBytes === document,
  trailingNewline: afterBytes.endsWith("\n"),
  stderrLastLine: overwrite.stderr.trim().split("\n").pop(),
});

// Symlink to an ordinary file: record the resulting kind.
const realFile = join(work, "real.txt");
writeFileSync(realFile, "keep");
const fileLink = join(work, "file-link.html");
symlinkSync(realFile, fileLink);
const viaLink = run(["export-html", dbPath, "-o", fileLink]);
const linkStat = lstatSync(fileLink);
record("symlink-to-ordinary-file", {
  exitCode: viaLink.exitCode,
  resultIsSymlink: linkStat.isSymbolicLink(),
  resultIsFile: linkStat.isFile(),
  realFileContent: readFileSync(realFile, "utf8"),
  linkContentEqualsDoc: readFileSync(fileLink, "utf8") === document,
});

// Write failure: the parent of the target is a regular file.
const blocker = join(work, "blocker");
writeFileSync(blocker, "not a dir");
const failTarget = join(blocker, "page.html");
const beforeFail = readdirSync(work).sort();
const failed = run(["export-html", dbPath, "-o", failTarget]);
record("write-failure", {
  exitCode: failed.exitCode,
  stdoutEmpty: failed.stdout.trim() === "",
  stderrNonEmpty: failed.stderr.trim() !== "",
  stderrStartsUsage: failed.stderr.startsWith("Usage"),
  noTempLeft: readdirSync(work).every((name) => !name.startsWith(".repo-graph-")),
  listingUnchanged: JSON.stringify(readdirSync(work).sort()) === JSON.stringify(beforeFail),
});

// Read-only parent (run as the current user, which can chmod).
const roDir = join(work, "ro");
mkdirSync(roDir, { recursive: true });
chmodSync(roDir, 0o500);
const roTarget = join(roDir, "page.html");
const roFailed = run(["export-html", dbPath, "-o", roTarget]);
chmodSync(roDir, 0o700);
record("write-failure-readonly-parent", {
  exitCode: roFailed.exitCode,
  stdoutEmpty: roFailed.stdout.trim() === "",
  targetAbsent: !existsSync(roTarget),
  noTempLeft: readdirSync(roDir).length === 0,
});

// Missing database creates no folder.
const missingDir = join(work, "absent");
const missing = run(["export-html", join(missingDir, "missing.db")]);
record("missing-database", {
  exitCode: missing.exitCode,
  stdoutEmpty: missing.stdout.trim() === "",
  line: missing.stderr.trim().split("\n").pop(),
  folderAbsent: !existsSync(missingDir),
});

console.log(JSON.stringify(results, null, 2));
