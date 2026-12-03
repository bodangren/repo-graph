// P3: --depth and --scope argument handling, and SQL-safety for odd file names in the blast radius.
import { makeProject, commitAll, runDiff, SCRATCH, join, mkdirSync, writeFileSync, readFileSync, sha } from "./lib";

// --- part A: odd names -------------------------------------------------------------------------
const oddNames = ["o'k", "p%q", "p_q", 'r"s', "t;u", "v w", "x$(id)", "y`id`", "z--flag", "ué"];
const files: Record<string, string> = {};
const importersOf: Record<string, string> = {};
oddNames.forEach((n, i) => {
  files[`src/${n}.ts`] = `export const v${i} = ${i};\n`;
  const spec = n.includes("'") ? `"./${n}"` : `'./${n}'`;
  const impName = `imp${i}`;
  importersOf[`src/${n}.ts`] = `src/${impName}.ts`;
  files[`src/${impName}.ts`] = `import { v${i} } from ${spec};\nexport const w${i} = v${i} + 1;\n`;
});
// a decoy importer of the plain file a.ts so that a LIKE on % or _ would show leakage
files["src/zdecoy.ts"] = 'import { a } from "./a";\nexport const zd = a();\n';
const p = makeProject("p3-names", files);
for (const n of oddNames) writeFileSync(join(p.root, `src/${n}.ts`), readFileSync(join(p.root, `src/${n}.ts`), "utf8") + "// changed\n");
commitAll(p.root, "change");
const dbBefore = sha(p.db);
const r = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root });
console.log("A exit", r.code, "ms", r.ms, "stderr bytes", r.err.length);
const j = JSON.parse(r.out);
let bad = 0;
for (const e of j.blastRadius) {
  const expected = importersOf[e.file];
  const got = e.dependents.map((d: any) => d.path);
  const ok = got.length === 1 && got[0] === expected;
  if (!ok) bad++;
  console.log(`  ${JSON.stringify(e.file)} dependents=${JSON.stringify(got)} expected=${expected} ${ok ? "OK" : "WRONG"}`);
}
console.log("A wrong entries:", bad, "of", j.blastRadius.length, "DB unchanged:", dbBefore === sha(p.db));

// --- part B: depth ----------------------------------------------------------------------------
const q = makeProject("p3-depth", { "src/c.ts": 'import { b } from "./b";\nexport const c = b();\n' });
writeFileSync(join(q.root, "src/a.ts"), readFileSync(join(q.root, "src/a.ts"), "utf8") + "// changed\n");
commitAll(q.root, "change");
console.log("B depth variants (value -> exit, depth in JSON, warnings count, first stderr line):");
const depths = ["1", "2", "3", "4", "10", "11", "9007199254740991", "9007199254740992", "99999999999999999999", "NaN", "-1", "0", "1e3", "1e400", "0x10", " 5", "5 ", "+5", "010", "1.5", "Infinity", "", "٣", "١٢"];
for (const d of depths) {
  const s = runDiff(q.db, ["base", "--json", "--depth", d], q.tmp, { cwd: q.root, timeout: 20000 });
  let depthOut: unknown = "-";
  let nw: unknown = "-";
  if (s.out) { try { const o = JSON.parse(s.out); depthOut = o.depth; nw = o.warnings.length; } catch { depthOut = "BAD-JSON"; } }
  console.log(`  ${JSON.stringify(d)} -> exit ${s.code} depth ${depthOut} warnings ${nw} ms ${s.ms} err0 ${JSON.stringify(s.err.split("\n")[0]!.slice(0, 90))}`);
}
for (const form of [["--depth=3"], ["-d", "2"], ["--depth", "2", "-d", "3"], ["--depth"], ["--depth", "--json"]]) {
  const s = runDiff(q.db, ["base", ...form], q.tmp, { cwd: q.root });
  console.log(`  form ${JSON.stringify(form)} -> exit ${s.code} err0 ${JSON.stringify(s.err.split("\n")[0]!.slice(0, 100))}`);
}

// --- part C: scope ----------------------------------------------------------------------------
console.log("C scope variants (value -> exit, scope in JSON, dependents per entry, valid JSON):");
const scopes = ["", "src", "src/", "src/c", "src2", "..", "../..", "/", "/etc", "/etc/passwd", ".*", "[", "(", "\\", "%", "_", "src/\u0000x", "a\nb", "\u001b[31mred", "‮src", "x".repeat(100_000), "src/" + "a/".repeat(30_000), "-x", "--", " "];
for (const sc of scopes) {
  let s;
  try { s = runDiff(q.db, ["base", "--json", "--depth", "2", "--scope", sc], q.tmp, { cwd: q.root, timeout: 20000 }); }
  catch (e) { console.log(`  ${JSON.stringify(sc.slice(0, 20))} spawn error ${(e as Error).message.slice(0, 80)}`); continue; }
  let info = "no-stdout";
  if (s.out) {
    try {
      const o = JSON.parse(s.out);
      info = `valid scopeEq=${o.scope === sc} dependents=${JSON.stringify(o.blastRadius.map((e: any) => e.dependentCount))}`;
    } catch { info = "BAD-JSON"; }
  }
  console.log(`  ${JSON.stringify(sc.length > 20 ? sc.slice(0, 20) + `...(${sc.length})` : sc)} -> exit ${s.code} ms ${s.ms} ${info} err0 ${JSON.stringify(s.err.split("\n")[0]!.slice(0, 80))}`);
}
// human output with a hostile scope never echoes it
const h = runDiff(q.db, ["base", "--scope", "\u001b]0;pwned\u0007src"], q.tmp, { cwd: q.root });
console.log("C human output with ESC scope: exit", h.code, "raw ESC in stdout:", h.out.includes("\u001b"), "raw ESC in stderr:", h.err.includes("\u001b"));
