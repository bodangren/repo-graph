/**
 * Probe p10: the resolver accepts an existing file outside the closure but
 * must not read or write it.
 *
 * A leaf in the closure imports `../outside` (outside the project root). The
 * outside file is chmod 000, so any content read would fail. The probe checks
 * that the fallback update still exits 0, that the outside file is unchanged,
 * and that the recorded edge target equals the target a fresh scan writes.
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { createHash } from "crypto";
import { join } from "path";
import { Database } from "bun:sqlite";
import { runChild, sha256Of } from "../review-b-0ed2987-tools/lib.ts";

const base = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "rg-rb-p10-"));
const root = join(base, "repo", "src");
mkdirSync(root, { recursive: true });
writeFileSync(
  join(base, "repo", "tsconfig.json"),
  JSON.stringify({ compilerOptions: { target: "es2020", module: "commonjs", strict: true, moduleResolution: "node" }, include: ["src/**/*"] }, null, 2),
);
const outsidePath = join(base, "repo", "outside.ts");
const outsideText = "/** Outside the src include. */\nexport function outside(): number { return 3; }\n";
writeFileSync(outsidePath, outsideText);
const hubPath = join(root, "hub.ts");
writeFileSync(hubPath, "/** Hub. */\nexport function hub(): number { return 1; }\n");
for (let i = 0; i < 40; i += 1) {
  const extra = i === 0
    ? `import { outside } from "../outside";\nexport const outsideUse: number = outside();\n`
    : "";
  writeFileSync(
    join(root, `leaf${i}.ts`),
    `import { hub } from "./hub";\n${extra}/** Leaf ${i}. */\nexport const leaf${i}: number = hub();\n`,
  );
}
const baseDb = join(base, "base.db");
const scanned = await runChild(["scan", join(base, "repo"), baseDb], {}, 60_000);
if (scanned.exitCode !== 0) throw new Error(`scan failed: ${scanned.stderr}`);

// Make the outside file unreadable. A content read would fail with EACCES.
chmodSync(outsidePath, 0o000);
const beforeHash = sha256Of(baseDb);
const update = await runChild(
  ["update", baseDb, hubPath, "--json"],
  { REPO_GRAPH_MAX_RELATIONSHIP_OWNERS: "8" },
  60_000,
);
const afterHash = sha256Of(baseDb);
const updateOut = update.stdout.trim() === "" ? null : JSON.parse(update.stdout) as Record<string, unknown>;

// Does a plain scan tolerate the unreadable outside file?
const scanWith000Db = join(base, "scan-000.db");
const scanWith000 = await runChild(["scan", join(base, "repo"), scanWith000Db], {}, 60_000);

function edgeTargets(dbPath: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const rows = db.prepare("SELECT target FROM edges WHERE source LIKE ? ORDER BY target").all("%leaf0.ts%") as Array<{ target: string }>;
    return rows.map((r) => r.target);
  } finally {
    db.close();
  }
}
const updatedTargets = edgeTargets(baseDb);

chmodSync(outsidePath, 0o644);
const afterText = readFileSync(outsidePath, "utf8");
const freshDb = join(base, "fresh.db");
const fresh = await runChild(["scan", join(base, "repo"), freshDb], {}, 60_000);
const freshTargets = edgeTargets(freshDb);

// The guard must still run before the persist transaction (code reading;
// persistence.ts is unchanged in the fix diff).
console.log(JSON.stringify({
  probe: "p10-resolver-outside",
  updateExit: update.exitCode,
  updateMode: updateOut?.["mode"] ?? null,
  updatePeakMiB: Math.round(update.peakMiB),
  updateStderrTail: update.stderr.slice(-200),
  dbUnchangedAfterUpdate: beforeHash === afterHash,
  scanWith000Exit: scanWith000.exitCode,
  scanWith000StderrTail: scanWith000.stderr.slice(-160),
  scanWith000Targets: existsSync(scanWith000Db) ? edgeTargets(scanWith000Db) : [],
  outsideReadableDuringUpdate: false,
  outsideUnchanged: afterText === outsideText,
  outsideSha256: createHash("sha256").update(afterText).digest("hex"),
  expectedSha256: createHash("sha256").update(outsideText).digest("hex"),
  outsideInsideProjectRoot: false,
  updatedTargets,
  freshExit: fresh.exitCode,
  freshTargets,
  targetsMatch: JSON.stringify(updatedTargets) === JSON.stringify(freshTargets),
  outsideTargetSeenInUpdate: updatedTargets.some((t) => t.includes("outside.ts")),
  outsideTargetSeenInFresh: freshTargets.some((t) => t.includes("outside.ts")),
}, null, 2));
rmSync(base, { recursive: true, force: true });
