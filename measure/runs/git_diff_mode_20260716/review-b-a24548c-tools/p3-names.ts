// P3: odd path names in the changed set. One project per name so one failure cannot hide another.
// Names: root '..x.ts' (S14), 'src/..x.ts', 'src/...ts', dir 'src/.../z.ts', dir 'src/..x/w.ts', trailing dot 'src/t.ts.', NFD vs NFC, case pair, backslash.
import { makeProject, commitAll, runDiff, SCRATCH, join, mkdirSync, writeFileSync, rmSync } from "./lib";

const tsconfig = '{"compilerOptions":{"strict":true,"target":"es2020","module":"commonjs"},"include":["**/*.ts"],"exclude":["node_modules"]}\n';
const fn = (n: string) => `export function ${n}(): number { return 1; }\n`;
const fnChanged = (n: string) => `export function ${n}(): number { return 1; }\nexport function ${n}Extra(): number { return 2; }\n`;

interface Case { label: string; rel: string; ext?: boolean }
const cases: Case[] = [
  { label: "root-dotdot-x", rel: "..x.ts" },
  { label: "src-dotdot-x", rel: "src/..x.ts" },
  { label: "src-three-dot-ts", rel: "src/...ts" },
  { label: "dir-three-dots", rel: "src/.../z.ts" },
  { label: "dir-dotdot-x", rel: "src/..x/w.ts" },
  { label: "trailing-dot", rel: "src/t.ts." },
  { label: "double-ext-dots", rel: "src/t..ts" },
  { label: "nfd", rel: "src/é.ts" },
  { label: "nfc", rel: "src/é.ts" },
  { label: "case-upper", rel: "src/A.ts" },
  { label: "backslash", rel: "src/b\\c.ts" },
  { label: "dotdot-slash-literal-dir", rel: "src/.. /q.ts" },
];
let i = 0;
for (const c of cases) {
  i++;
  const name = `p3-${i}`;
  const fname = "f" + i;
  const p = makeProject(name, { [c.rel]: fn(fname) }, tsconfig);
  // change content of the odd file (modified) and add a plain new file in the same commit
  writeFileSync(join(p.root, c.rel), fnChanged(fname));
  writeFileSync(join(p.root, "src/plain.ts"), fn("plain"));
  commitAll(p.root, "change");
  const r = runDiff(p.db, ["base", "--json"], p.tmp, { cwd: p.root, timeout: 20000 });
  let summary = "";
  try {
    const rep = JSON.parse(r.out);
    summary = rep.files.map((f: any) => `${JSON.stringify(f.path)}:${f.status}:${f.nodes?.added ?? "null"}/${f.nodes?.removed ?? "null"}/${f.nodes?.changed ?? "null"}:${f.deltaReason ?? "-"}`).join(" | ") + ` unknown=${rep.unknown} ignored=${rep.ignored}`;
  } catch {
    summary = "(no JSON) " + r.out.slice(0, 80);
  }
  console.log(`[${c.label}] exit=${r.code} ms=${r.ms} ${summary}`);
  if (r.err.trim()) console.log("   stderr:", JSON.stringify(r.err.slice(0, 300)));
}
