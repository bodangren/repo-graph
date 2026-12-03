// Q2: in-process fs call-site trace of runDiff. Patches the fs functions the diff code uses, records the nearest graphing-tools frame
// (file:line) of every call, then reports which call sites touch the file system. The D4 loop (diff.ts lines of the "for (const file of report.files)"
// block) and blastRadius / affected.ts / reach.ts must show no fs call. usage: bun q2-fs-callsites.ts <project-root> <db> <ref>
import { createRequire } from "module";
import { Database } from "bun:sqlite";
const fs = createRequire(import.meta.url)("fs") as Record<string, unknown>;
import { REPO } from "./lib";

const calls: Array<{ fn: string; arg: string; site: string }> = [];
const names = ["readFileSync", "statSync", "lstatSync", "existsSync", "realpathSync", "openSync", "readdirSync", "readlinkSync", "accessSync"] as const;
const mod = fs as unknown as Record<string, (...a: unknown[]) => unknown>;
for (const n of names) {
  const orig = mod[n]!;
  mod[n] = function patched(this: unknown, ...a: unknown[]): unknown {
    const stack = new Error().stack ?? "";
    const frame = stack.split("\n").find((l) => l.includes("/graphing-tools/") && !l.includes("q2-fs-callsites")) ?? "(non-repo frame)";
    const m = frame.match(/graphing-tools\/([^:)]+):(\d+)/);
    calls.push({ fn: n, arg: String(a[0]).slice(-48), site: m ? `${m[1]}:${m[2]}` : frame.trim().slice(0, 80) });
    return orig.apply(this, a);
  };
}

const [root, dbPath, ref, ...rest] = process.argv.slice(2);
const { runDiff } = await import(`${REPO}/graphing-tools/diff.ts`);
const db = new Database(dbPath!, { readonly: true });
const origErr = console.error;
let firstWarnAt = -1;
console.error = (...a: unknown[]) => { if (firstWarnAt < 0) firstWarnAt = calls.length; origErr(...(a as [unknown])); };
process.chdir(root!);
const result = runDiff(db, { dbPath: dbPath!, ref: ref!, committed: rest.includes("--committed"), json: true, strict: false, depth: undefined, scope: undefined } as never);
console.error = origErr;
const bySite = new Map<string, number>();
for (const c of calls) bySite.set(`${c.site} ${c.fn}`, (bySite.get(`${c.site} ${c.fn}`) ?? 0) + 1);
console.log("exit", result.exitCode, "fs calls total", calls.length, "calls before first warning print", firstWarnAt, "after", calls.length - firstWarnAt);
for (const [k, v] of [...bySite.entries()].sort()) console.log("  ", k, "x" + v);
const d4 = calls.filter((c) => /^diff\.ts:(4[4-9]\d|3[7-9]\d)$/.test(c.site));
console.log("fs calls from diff.ts lines 370-499 (blastRadius, runDiff D4 loop):", d4.length);
const aff = calls.filter((c) => /^(affected|reach)\.ts/.test(c.site));
console.log("fs calls from affected.ts / reach.ts:", aff.length);
