/**
 * Phase 3 acceptance probe. Reads only; writes only under the scratch folder.
 * Lives under measure/runs so the repo outside measure/runs stays untouched.
 */
import { Database } from "bun:sqlite";
import { createHash } from "crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { createSchema } from "../../../../graphing-tools/schema";

const REPO = "/home/daniebo/Desktop/repo-graph";
const CLI = join(REPO, "graphing-tools/repo-graph.ts");
let failures = 0;
let checks = 0;

function check(name: string, ok: boolean, detail: string = ""): void {
  checks++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

function spawn(args: string[], cwd: string) {
  const proc = Bun.spawnSync(["bun", CLI, ...args], {
    cwd,
    env: { ...process.env, TMPDIR: join(cwd, "tmp") },
  });
  return {
    code: proc.exitCode ?? -1,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

const scratch = process.argv[2] ?? mkdtempSync(join(tmpdir(), "rg-accept-p3-"));
mkdirSync(scratch, { recursive: true });
mkdirSync(join(scratch, "tmp"), { recursive: true });
const dbPath = join(scratch, "tiny.db");

const long201 = "b".repeat(201);
const emojiName = "x".repeat(198) + "😀" + "yy";
const exact200 = "c".repeat(200);
const hostileName = "</script><script>alert(1)</script>\u2028a\u2029b";
const root = "/rg-probe";
const idOf = (name: string) => `function:${root}/src/a.ts:${name}`;
const clsId = `class:${root}/src/b.ts:Box`;

{
  const db = new Database(dbPath);
  createSchema(db);
  db.prepare("INSERT INTO meta (key, value) VALUES ('project_root', ?)").run(root);
  const insert = db.prepare(
    "INSERT INTO nodes (id, type, name, file_path, package_id, tags) VALUES (?, ?, ?, ?, ?, NULL)",
  );
  insert.run(idOf("a"), "function", "a", `${root}/src/a.ts`, "root");
  insert.run(idOf(long201), "function", long201, `${root}/src/a.ts`, "root");
  insert.run(idOf(emojiName), "function", emojiName, `${root}/src/a.ts`, "root");
  insert.run(idOf(exact200), "function", exact200, `${root}/src/a.ts`, "root");
  insert.run(idOf(hostileName), "function", hostileName, `${root}/src/a.ts`, "root");
  insert.run(idOf("beta"), "function", "beta", `${root}/src/a.ts`, "root");
  insert.run(clsId, "class", "Box", `${root}/src/b.ts`, "root");
  const edge = db.prepare("INSERT INTO edges (source, target, type, direction) VALUES (?, ?, ?, 'forward')");
  edge.run(idOf("a"), idOf("beta"), "calls");
  edge.run(idOf("beta"), idOf("x"), "calls");
  edge.run(idOf("x"), clsId, "calls");
  db.close();
}

function dbState(path: string) {
  return {
    sha: createHash("sha256").update(readFileSync(path)).digest("hex"),
    mtime: statSync(path).mtimeMs,
  };
}
const before = dbState(dbPath);

// 1. Criterion 2 shape: --from root --depth 2 -o
const crit = spawn(["export-html", dbPath, "--from", idOf("beta"), "--depth", "2", "-o", "crit2.html"], scratch);
check("Criterion 2 exit 0", crit.code === 0, String(crit.code));
check("Criterion 2 stdout empty", crit.stdout === "");
check("Criterion 2 Wrote line", /Wrote .*: \d+ nodes, \d+ edges/.test(crit.stderr), crit.stderr.trim());
const critHtml = readFileSync(join(scratch, "crit2.html"), "utf8");
check("Criterion 2 file has no trailing newline", !critHtml.endsWith("\n"));
check("Criterion 2 two scripts", (critHtml.match(/<script/g) ?? []).length === 2 && (critHtml.match(/<\/script>/g) ?? []).length === 2);

// 2. Label cap and hostile escaping through --node-type function
const run = spawn(["export-html", dbPath, "--node-type", "function", "-o", "page.html"], scratch);
check("export-html exit 0", run.code === 0, String(run.code));
const html = readFileSync(join(scratch, "page.html"), "utf8");
const dataMatch = /<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/.exec(html);
check("data block found", dataMatch !== null);
const data = JSON.parse(dataMatch?.[1] ?? "{}") as {
  nodes: Array<{ id: string; label: string; type: string; file: string; package: string | null; x: number; y: number }>;
  edges: number[][];
  edgeTypes: string[];
};
check("node type filter keeps only function", data.nodes.every((n) => n.type === "function"), `${data.nodes.length} nodes`);
check("node order by id", data.nodes.every((n, i) => i === 0 || Buffer.compare(Buffer.from(data.nodes[i - 1]!.id), Buffer.from(n.id)) < 0));
check("edge triples are integers in range", data.edges.every((e) => e.length === 3 && e.every((v) => Number.isInteger(v) && v >= 0 && v < data.nodes.length)));
check("edgeTypes sorted distinct", data.edgeTypes.length === new Set(data.edgeTypes).size && data.edgeTypes.every((t, i) => i === 0 || Buffer.compare(Buffer.from(data.edgeTypes[i - 1]!), Buffer.from(t)) < 0));
check("coordinates finite and one decimal", data.nodes.every((n) => Number.isFinite(n.x) && Number.isFinite(n.y) && /^-?\d+(\.\d)?$/.test(String(n.x)) && /^-?\d+(\.\d)?$/.test(String(n.y))));

const byId = new Map(data.nodes.map((n) => [n.id, n]));
const longLabel = byId.get(idOf(long201))?.label ?? "";
check("201 code points cap to 199 plus ellipsis", longLabel === "b".repeat(199) + "…" && [...longLabel].length === 200);
check("exact 200 stays whole", byId.get(idOf(exact200))?.label === exact200);
const emojiLabel = byId.get(idOf(emojiName))?.label ?? "";
check("emoji cap keeps 198 x plus emoji plus ellipsis", emojiLabel === "x".repeat(198) + "😀" + "…" && !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emojiLabel));
check("hostile name round-trips exactly", byId.get(idOf(hostileName))?.label === hostileName);
check("raw hostile script absent", !html.includes(hostileName));
check("raw U+2028/U+2029 absent", !html.includes("\u2028") && !html.includes("\u2029"));
check("page has textContent hooks", html.includes("textContent") && !html.includes("innerHTML"));
check("page sets dataset.rendered", html.includes("dataset.rendered"));

const outside = html.replace(dataMatch?.[0] ?? "", "");
check("no external URL outside data", !/https?:\/\//.test(outside) && !/\bsrc\s*=/.test(outside) && !/\bhref\s*=/.test(outside) && !/@import/.test(outside) && !/url\(/.test(outside));
check("skeleton tags", html.includes('<!DOCTYPE html>') && html.includes('<html lang="en">') && html.includes('<meta charset="utf-8">') && html.includes('id="rg-canvas"') && html.includes('id="rg-search"') && html.includes('id="rg-details"') && html.includes('id="rg-legend"') && html.includes("<h1>"));

// 3. Determinism
spawn(["export-html", dbPath, "--node-type", "function", "-o", "page2.html"], scratch);
check("two runs byte equal", readFileSync(join(scratch, "page.html")).equals(readFileSync(join(scratch, "page2.html"))));

// 4. Title escaping
const titleRun = spawn(["export-html", dbPath, "--node-type", "function", "--title", `<b>&"x'`, "-o", "title.html"], scratch);
const titleHtml = readFileSync(join(scratch, "title.html"), "utf8");
check("title run exit 0", titleRun.code === 0, String(titleRun.code));
check("title escaped in title", titleHtml.includes("<title>&lt;b&gt;&amp;&quot;x&#39;</title>"));
check("title escaped in h1", titleHtml.includes("<h1>&lt;b&gt;&amp;&quot;x&#39;</h1>"));
check("title adds no script", (titleHtml.match(/<script/g) ?? []).length === 2);

// 5. Refusals and exit codes
const absDb = resolve(dbPath);
const dbRefusal = spawn(["export-html", dbPath, "-o", dbPath], scratch);
check("refuse database exit 2", dbRefusal.code === 2, String(dbRefusal.code));
check("refuse database exact line", dbRefusal.stderr.trim() === `Refused --output ${absDb}: it is the database file.`, dbRefusal.stderr.trim());
check("refuse database stdout empty", dbRefusal.stdout === "");
const dirPath = join(scratch, "adir");
mkdirSync(dirPath, { recursive: true });
const dirRefusal = spawn(["export-html", dbPath, "-o", dirPath], scratch);
check("refuse directory exit 2", dirRefusal.code === 2, String(dirRefusal.code));
check("refuse directory exact line", dirRefusal.stderr.trim() === `Refused --output ${resolve(dirPath)}: it is a directory.`, dirRefusal.stderr.trim());
const depthNoFrom = spawn(["export-html", dbPath, "--depth", "2"], scratch);
check("depth without from exit 2", depthNoFrom.code === 2 && depthNoFrom.stderr.startsWith("Usage"), `${depthNoFrom.code} ${depthNoFrom.stderr.trim()}`);
const noMatch = spawn(["export-html", dbPath, "--from", "no-such-node-xyz"], scratch);
check("no match exit 1", noMatch.code === 1 && noMatch.stdout === "" && noMatch.stderr.includes("(no matches)"), `${noMatch.code}`);
const repeatTitle = spawn(["export-html", dbPath, "--title", "a", "--title", "b"], scratch);
check("repeated title exit 2", repeatTitle.code === 2, String(repeatTitle.code));

// 6. Read-only
const after = dbState(dbPath);
check("database sha and mtime unchanged", before.sha === after.sha && before.mtime === after.mtime);
check("no sidecar files", !["-wal", "-shm", "-journal"].some((suffix) => existsSync(dbPath + suffix)));
check("only expected files in scratch", readdirSync(scratch).sort().join(",") === "adir,crit2.html,page.html,page2.html,tiny.db,title.html,tmp", readdirSync(scratch).sort().join(","));

// 7. DOT parity for Criterion 1 and 4 on the tiny database
const dot = spawn(["export-dot", dbPath, "--node-type", "function", "-o", "page.dot"], scratch);
check("export-dot exit 0", dot.code === 0, String(dot.code));
const dotText = readFileSync(join(scratch, "page.dot"), "utf8");
check("DOT first and last line", dotText.startsWith("digraph repo_graph {\n") && dotText.endsWith("}") && !dotText.endsWith("\n"));
const nodeLines = dotText.split("\n").filter((line) => line.includes("[label=") && !line.startsWith("label=") && !line.includes(" -> "));
check("DOT function nodes all box", nodeLines.length > 0 && nodeLines.every((line) => line.includes("shape=box")), `${nodeLines.length} nodes`);
const edgeLines = dotText.split("\n").filter((line) => line.includes(" -> "));
check("DOT edges carry calls label", edgeLines.length > 0 && edgeLines.every((line) => line.includes('[label="calls"]')), `${edgeLines.length} edges`);
const dotIds = new Set([...dotText.matchAll(/^\s*"([^"]+)"/gm)].map((m) => m[1]!));
check("DOT endpoints declared", edgeLines.every((line) => {
  const m = /^\s*"([^"]+)" -> "([^"]+)"/.exec(line);
  return m !== null && dotIds.has(m[1]!) && dotIds.has(m[2]!);
}));

// 8. Real database: package filter and node-type filter live
const realDb = join(REPO, "graph.db");
if (existsSync(realDb)) {
  const realBefore = dbState(realDb);
  const pkg = spawn(["export-html", realDb, "--package", "root", "-o", join(scratch, "real-pkg.html")], scratch);
  check("real package export exit 0", pkg.code === 0, pkg.stderr.trim().slice(0, 200));
  const pkgHtml = readFileSync(join(scratch, "real-pkg.html"), "utf8");
  const pkgData = /<script type="application\/json" id="rg-data">([\s\S]*?)<\/script>/.exec(pkgHtml);
  const pkgJson = JSON.parse(pkgData?.[1] ?? "{}") as { nodes: Array<{ package: string | null }> };
  check("real package filter all root", pkgJson.nodes.length > 0 && pkgJson.nodes.every((n) => n.package === "root"), `${pkgJson.nodes.length} nodes`);
  const fnDot = spawn(["export-dot", realDb, "--node-type", "function", "-o", join(scratch, "real-fn.dot")], scratch);
  const fnDotText = readFileSync(join(scratch, "real-fn.dot"), "utf8");
  const fnNodes = fnDotText.split("\n").filter((line) => line.includes("[label=") && !line.startsWith("label=") && !line.includes(" -> "));
  check("real node-type function DOT all box", fnDot.code === 0 && fnNodes.length > 0 && fnNodes.every((line) => line.includes("shape=box")), `${fnNodes.length} nodes`);
  const realAfter = dbState(realDb);
  check("real database unchanged", realBefore.sha === realAfter.sha && realBefore.mtime === realAfter.mtime);
} else {
  check("real graph.db present", false);
}

console.log(`\n${checks} checks, ${failures} failed`);
if (failures > 0) process.exit(1);
