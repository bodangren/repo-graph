// P1: ref and argv injection probes.
import { makeProject, changeProject, runDiff, existsSync, writeFileSync, join, SCRATCH } from "./lib";

const { root, db, tmp } = makeProject("p1");
changeProject(root);

const cases: Array<[string, string[]]> = [
  ["normal tag", ["base"]],
  ["normal HEAD~1", ["HEAD~1"]],
  ["--output=marker", ["--output=" + join(SCRATCH, "work/p1/MARK-output")]],
  ["--upload-pack", ["--upload-pack=touch " + join(SCRATCH, "work/p1/MARK-up")]],
  ["-c core.pager", ["-c", "core.pager=touch " + join(SCRATCH, "work/p1/MARK-pager")]],
  ["-c as single token", ["-ccore.pager=x"]],
  ["--exec", ["--exec=touch " + join(SCRATCH, "work/p1/MARK-exec")]],
  ["--", ["--"]],
  ["-", ["-"]],
  ["ref with newline", ["base\n--output=" + join(SCRATCH, "work/p1/MARK-nl")]],
  ["ref with space", ["base --output=" + join(SCRATCH, "work/p1/MARK-sp")]],
  ["ref with tab", ["base\t--stat"]],
  ["range two-dot", ["base..HEAD"]],
  ["range three-dot", ["base...HEAD"]],
  ["empty ref", [""]],
  ["blob rev", ["HEAD:readme.txt"]],
  ["tree rev", ["HEAD^{tree}"]],
  ["msg search", [":/change"]],
  ["ref HEAD@{0}", ["HEAD@{0}"]],
  ["ref with caret commit already", ["base^{commit}"]],
  ["ref with long junk", ["x".repeat(100000)]],
  ["ref with ESC", ["\u001b[2Jbase"]],
  ["ref non-breaking space", ["base x"]],
  ["--committed", ["base", "--committed"]],
  ["flag before positional", ["--committed", "base"]],
  ["--flag=value", ["base", "--depth=3"]],
  ["scope value starts dash", ["base", "--scope", "-x"]],
  ["scope odd value", ["base", "--scope", "../../etc"]],
];
for (const [label, args] of cases) {
  const r = runDiff(db, args, tmp);
  console.log(`## ${label} -> exit=${r.code}`);
  console.log("  out:", JSON.stringify((r.out ?? "").slice(0, 300)));
  console.log("  err:", JSON.stringify((r.err ?? "").slice(0, 200)));
}
for (const m of ["MARK-output", "MARK-up", "MARK-pager", "MARK-exec", "MARK-nl", "MARK-sp"]) {
  console.log("marker", m, existsSync(join(SCRATCH, "work/p1", m)) ? "CREATED (BAD)" : "absent");
}

// NUL in the ref through main() directly (a CLI argv cannot hold NUL).
const { main } = await import("../../../../graphing-tools/repo-graph");
const lines: string[] = [];
const origErr = console.error;
const origLog = console.log;
console.error = (...a: unknown[]) => lines.push("ERR " + a.join(" "));
console.log = (...a: unknown[]) => lines.push("OUT " + a.join(" "));
let code: unknown;
try {
  code = await main(["bun", "repo-graph", "diff", db, "base\u0000x"]);
} catch (e) {
  code = "THROW " + (e as Error).message;
}
console.error = origErr;
console.log = origLog;
console.log("## NUL ref via main() ->", code, JSON.stringify(lines));
