// P4: size and time limits. Usage: bun p4-limits.ts <scenario>
import { makeProject, commitAll, git, join, mkdirSync, writeFileSync, rmSync, spawnSync } from "./lib";
import { runWatched, brief } from "./watch";

const scenario = process.argv[2] ?? "";
const mb = (n: number): string => "x".repeat(0) + n + "MB";

async function bigFile(kind: "decls" | "comment", sizeMB: number): Promise<void> {
  const p = makeProject(`p4-big-${kind}-${sizeMB}`);
  const lines: string[] = [];
  if (kind === "decls") {
    const per = 22;
    const count = Math.floor((sizeMB * 1024 * 1024) / per);
    for (let i = 0; i < count; i++) lines.push(`export const x${i} = ${i};`);
  } else {
    const line = "// " + "c".repeat(77) + "\n";
    lines.push(line.repeat(Math.floor((sizeMB * 1024 * 1024) / line.length)));
  }
  writeFileSync(join(p.root, "src/huge.ts"), lines.join("\n") + "\n");
  commitAll(p.root, "huge");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 150000, 9000);
  console.log(`big ${kind} ${mb(sizeMB)}: ${brief(w)}`);
  console.log("   head:", w.out.slice(0, 260));
}

async function manyAdded(n: number): Promise<void> {
  const p = makeProject(`p4-added-${n}`);
  mkdirSync(join(p.root, "src/many"), { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(p.root, `src/many/f${i}.ts`), `export const v${i} = ${i};\n`);
  commitAll(p.root, "many");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 150000, 9000);
  console.log(`${n} added: ${brief(w)}`);
}

async function manyModified(n: number): Promise<void> {
  const files: Record<string, string> = {};
  for (let i = 0; i < n; i++) files[`src/many/f${i}.ts`] = `export const v${i} = ${i};\n`;
  const p = makeProject(`p4-mod-${n}`, files);
  for (let i = 0; i < n; i++) writeFileSync(join(p.root, `src/many/f${i}.ts`), `export const v${i} = ${i + 1};\nexport const w${i} = 1;\n`);
  commitAll(p.root, "mod");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 170000, 9000);
  let summary = "";
  try {
    const j = JSON.parse(w.out);
    const real = j.files.filter((f: any) => f.nodes?.added !== null && f.nodes !== undefined).length;
    const over = j.files.filter((f: any) => f.deltaReason === "over-budget").length;
    summary = `files=${j.files.length} realCounts=${real} overBudget=${over}`;
  } catch { summary = "no json"; }
  console.log(`${n} modified: ${brief(w)} ${summary}`);
}

async function manyRemoved(n: number): Promise<void> {
  const files: Record<string, string> = {};
  for (let i = 0; i < n; i++) files[`src/many/f${i}.ts`] = `export const v${i} = ${i};\n`;
  const p = makeProject(`p4-rm-${n}`, files);
  rmSync(join(p.root, "src/many"), { recursive: true, force: true });
  commitAll(p.root, "rm");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 170000, 9000);
  console.log(`${n} removed: ${brief(w)}`);
}

async function nesting(kind: string, depth: number): Promise<void> {
  const p = makeProject(`p4-nest-${kind}-${depth}`);
  let body = "";
  if (kind === "paren") body = "export const x = " + "(".repeat(depth) + "1" + ")".repeat(depth) + ";\n";
  if (kind === "array") body = "export const x = " + "[".repeat(depth) + "1" + "]".repeat(depth) + ";\n";
  if (kind === "call") body = "export const x = " + "f(".repeat(depth) + "1" + ")".repeat(depth) + ";\nfunction f(a: any) { return a; }\n";
  if (kind === "binary") body = "export const x = 1" + "+1".repeat(depth) + ";\n";
  if (kind === "block") body = "export function g() " + "{".repeat(depth) + "}".repeat(depth) + "\n";
  writeFileSync(join(p.root, "src/deep.ts"), body);
  commitAll(p.root, "deep");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 120000, 9000);
  console.log(`nest ${kind} ${depth} (${body.length} bytes): ${brief(w)}`);
  console.log("   head:", w.out.slice(0, 200));
}

async function redos(word: string, count: number): Promise<void> {
  const p = makeProject(`p4-redos-${word}-${count}`);
  const body = (word + " ").repeat(count) + "\n";
  writeFileSync(join(p.root, "src/redos.ts"), body);
  commitAll(p.root, "redos");
  const w = await runWatched(p.db, ["base", "--json"], p.tmp, p.root, 150000, 9000);
  console.log(`redos '${word} ' x ${count} (${body.length} bytes): ${brief(w)}`);
}

async function main(): Promise<void> {
  const [kind, a, b] = [process.argv[2], process.argv[3], process.argv[4]];
  switch (kind) {
    case "big": return bigFile(a as "decls" | "comment", Number(b));
    case "added": return manyAdded(Number(a));
    case "modified": return manyModified(Number(a));
    case "removed": return manyRemoved(Number(a));
    case "nest": return nesting(a!, Number(b));
    case "redos": return redos(a!, Number(b));
    default: console.log("unknown scenario", scenario);
  }
}
await main();
void git; void spawnSync;
