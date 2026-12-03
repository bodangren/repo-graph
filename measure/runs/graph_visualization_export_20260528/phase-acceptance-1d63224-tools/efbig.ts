// Live check of spec.md:203 (remove the temp file when a write fails) and spec.md:210 (a write failure exits 4).
// A file-size limit (ulimit -f) with SIGXFSZ ignored makes the write of the temp file fail after the file exists.
// Usage: bun efbig.ts <repo-or-copy> <db> <outDir> [x5]   (x5 mutates repo-graph.ts in a scratch copy: no temp cleanup)
import { spawnSync } from "child_process";
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

const repo = process.argv[2]!;
const db = process.argv[3]!;
const outDir = process.argv[4]!;
const mutate = process.argv[5] === "x5";
const rg = join(repo, "graphing-tools/repo-graph.ts");
const original = readFileSync(rg, "utf8");
try {
  if (mutate) {
    const from = "    } finally {\n      rmSync(temporaryPath, { force: true });\n    }";
    if (original.split(from).length - 1 !== 1) throw new Error("x5 edit not applied");
    writeFileSync(rg, original.replace(from, () => "    } catch (e) {\n      throw e;\n    }"));
  }
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const target = join(outDir, "out.dot");
  const r = spawnSync("bash", ["-c", 'trap "" XFSZ; ulimit -f 1; exec bun "$0" export-dot "$1" -o "$2"', rg, db, target], { encoding: "buffer" });
  console.log(`variant=${mutate ? "X5 (no cleanup)" : "HEAD"} exit=${r.status} signal=${r.signal} stdoutBytes=${r.stdout.length}`);
  console.log("stderr:", JSON.stringify(r.stderr.toString().trimEnd().slice(0, 200)));
  console.log("folder after:", JSON.stringify(readdirSync(outDir)));
} finally {
  if (mutate) {
    writeFileSync(rg, original);
    console.log(`RESTORED=${readFileSync(rg, "utf8") === original}`);
  }
}
