import { Database } from "bun:sqlite";
import { relative, resolve, sep } from "path";
import { getProjectRoot } from "./meta";
import { resolveGitRef, runGit } from "./git";
import type { DiffCommandArgs } from "./contract";
import { ExitCode } from "./contract";

interface DiffFile {
  path: string;
  gitStatus: "A" | "M" | "D" | "T";
  renamedFrom?: string;
}

interface DiffReport {
  ref: string;
  committed: boolean;
  files: DiffFile[];
  unknown: number;
  ignored: number;
}

/** Result of one D1 git-ref discovery run. */
export interface DiffResult {
  output: string;
  exitCode: number;
  error?: string;
}

function projectRelativePath(projectRoot: string, path: string): string {
  const absolute = resolve(projectRoot, path);
  return relative(projectRoot, absolute).split(sep).join("/");
}

function parseGitDiff(projectRoot: string, text: string): { files: DiffFile[]; ignored: number } {
  const fields = text.split("\0");
  const files: DiffFile[] = [];
  let ignored = 0;
  const addPath = (path: string, gitStatus: DiffFile["gitStatus"], renamedFrom?: string): void => {
    const relativePath = projectRelativePath(projectRoot, path);
    if (!/\.(?:ts|tsx)$/.test(relativePath)) {
      ignored++;
      return;
    }
    files.push({ path: relativePath, gitStatus, ...(renamedFrom === undefined ? {} : { renamedFrom }) });
  };
  for (let i = 0; i < fields.length && fields[i] !== ""; ) {
    const status = fields[i++]!;
    if (status.startsWith("R") || status.startsWith("C")) {
      const oldPath = fields[i++];
      const newPath = fields[i++];
      if (oldPath === undefined || newPath === undefined) break;
      addPath(oldPath, "D");
      addPath(newPath, "A", projectRelativePath(projectRoot, oldPath));
      continue;
    }
    const path = fields[i++];
    if (path === undefined) break;
    const code = status[0];
    if (code === "A" || code === "M" || code === "D" || code === "T") addPath(path, code);
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return { files, ignored };
}

function formatHuman(report: DiffReport): string {
  const lines = report.files.map((file) => {
    const label = file.gitStatus === "A" ? "added" : file.gitStatus === "D" ? "removed" : "modified";
    return `${file.path}: ${label}${file.renamedFrom === undefined ? "" : ` (renamed from ${file.renamedFrom})`}`;
  });
  lines.push(`Ignored: ${report.ignored}`, `Unknown: ${report.unknown}`);
  return lines.join("\n");
}

/**
 * Discover changed TypeScript paths from a git ref without writing to the graph.
 *
 * @param db Read-only graph database.
 * @param args Parsed diff options.
 * @returns The Phase 1 report, or a usage error with exit code 2.
 */
export function runDiff(db: Database, args: DiffCommandArgs): DiffResult {
  const projectRoot = getProjectRoot(db);
  if (!projectRoot) return { output: "", error: "no project root", exitCode: ExitCode.Ambiguous };

  const inside = runGit(["rev-parse", "--is-inside-work-tree"], projectRoot);
  if (inside?.trim() !== "true") {
    return {
      output: "",
      error: `not inside a git work tree: ${projectRoot}`,
      exitCode: ExitCode.Ambiguous,
    };
  }

  const resolved = resolveGitRef(args.ref, projectRoot);
  if ("error" in resolved) return { output: "", error: resolved.error, exitCode: ExitCode.Ambiguous };

  const gitArgs = ["diff", "-z", "--name-status", "-M", "--relative", resolved.sha];
  if (args.committed) gitArgs.push("HEAD");
  gitArgs.push("--");
  const names = runGit(gitArgs, projectRoot);
  if (names === undefined) throw new Error(`Git diff failed for ref ${args.ref}.`);

  const discovered = parseGitDiff(projectRoot, names);
  const report: DiffReport = {
    ref: args.ref,
    committed: args.committed,
    files: discovered.files,
    unknown: 0,
    ignored: discovered.ignored,
  };
  return {
    output: args.json ? JSON.stringify(report) : formatHuman(report),
    exitCode: ExitCode.Success,
  };
}
