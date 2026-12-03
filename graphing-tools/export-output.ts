import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "fs";
import { dirname, resolve, join } from "path";
import { randomUUID } from "crypto";

/** Resolve and validate an export target against the database path. */
export function resolveExportOutput(
  dbPath: string,
  requestedPath: string,
): { path: string; refusal?: string } {
  const outputPath = resolve(requestedPath);
  const dbResolvedPath = resolve(dbPath);
  if (existsSync(outputPath)) {
    if (statSync(outputPath).isDirectory()) {
      return { path: outputPath, refusal: `Refused --output ${outputPath}: it is a directory.` };
    }
    const databasePath = existsSync(dbPath) ? realpathSync(dbPath) : dbResolvedPath;
    if (realpathSync(outputPath) === databasePath) {
      return { path: outputPath, refusal: `Refused --output ${outputPath}: it is the database file.` };
    }
  }
  if (outputPath === dbResolvedPath) {
    return { path: outputPath, refusal: `Refused --output ${outputPath}: it is the database file.` };
  }
  return { path: outputPath };
}

/** Atomically replace an export target and remove a temporary file on failure. */
export function writeExportOutput(outputPath: string, document: string): void {
  const outputDir = dirname(outputPath);
  mkdirSync(outputDir, { recursive: true });
  const temporaryPath = join(outputDir, `.repo-graph-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporaryPath, document, "utf8");
    renameSync(temporaryPath, outputPath);
  } finally {
    rmSync(temporaryPath, { force: true });
  }
}
