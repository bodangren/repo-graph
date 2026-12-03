import { Database } from "bun:sqlite";
import { existsSync, lstatSync, realpathSync, statSync } from "fs";
import { Project } from "ts-morph";
import { isAbsolute, relative, resolve, sep } from "path";
import { getProjectRoot, isFileStale } from "./meta";
import { resolveGitRef, runGit } from "./git";
import type { DiffCommandArgs } from "./contract";
import { ExitCode } from "./contract";
import { discoverIncrementalClosure } from "./incremental";
import { scanProject } from "./scanner";
import { edgeKey } from "./persistence";
import { computeAffected, isTestFile } from "./affected";
import { canUseReachTable } from "./reach";

const DIFF_PARSE_BUDGET = 500;
const DIFF_CLOSURE_BUDGET = { maxFiles: 2000, maxDepth: 3, maxRelationshipOwners: 1000 } as const;

class DiffBudgetError extends Error {}

interface DiffFile {
  path: string;
  gitStatus: "A" | "M" | "D" | "T";
  renamedFrom?: string;
  status?: "modified" | "added" | "removed";
  nodes?: { added: number | null; removed: number | null; changed: number | null };
  edges?: { added: number | null; removed: number | null };
  deltaReason?: "scan-current" | "over-budget" | "unsafe-path";
}

interface DiffTotals {
  nodes: { added: number; removed: number; changed: number };
  edges: { added: number; removed: number };
}

interface DiffReport {
  ref: string;
  committed: boolean;
  files: DiffFile[];
  unknown: number;
  ignored: number;
  totals?: DiffTotals;
  blastRadius?: BlastRadiusEntry[];
  depth?: number;
  scope?: string;
  warnings?: string[];
}

interface BlastRadiusEntry {
  file: string;
  dependentCount: number;
  dependents: Array<{ path: string; group: "source" | "test" }>;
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
    const label = file.status ?? (file.gitStatus === "A" ? "added" : file.gitStatus === "D" ? "removed" : "modified");
    return `${safeHumanPath(file.path)}: ${label}${file.renamedFrom === undefined ? "" : ` (renamed from ${safeHumanPath(file.renamedFrom)})`}${file.deltaReason === undefined ? "" : ` (${file.deltaReason})`}`;
  });
  lines.push(`Ignored: ${report.ignored}`, `Unknown: ${report.unknown}`);
  if (report.totals) {
    const { nodes, edges } = report.totals;
    lines.push(`Totals: nodes added ${nodes.added}, removed ${nodes.removed}, changed ${nodes.changed}; edges added ${edges.added}, removed ${edges.removed}`);
  }
  for (const entry of report.blastRadius ?? []) {
    lines.push(`${safeHumanPath(entry.file)}: ${entry.dependentCount} dependents`);
    const sources = entry.dependents.filter((dependent) => dependent.group === "source");
    const tests = entry.dependents.filter((dependent) => dependent.group === "test");
    if (sources.length > 0) {
      lines.push(`source (${sources.length}):`);
      for (const dependent of sources) lines.push(`  ${safeHumanPath(dependent.path)}`);
    }
    if (tests.length > 0) {
      lines.push(`tests (${tests.length}):`);
      for (const dependent of tests) lines.push(`  ${safeHumanPath(dependent.path)}`);
    }
  }
  return lines.join("\n");
}

interface StoredNodeRow {
  id: string;
  file_path: string;
  line_start: number | null;
  line_end: number | null;
  summary: string | null;
  documentation: string | null;
  tags: string | null;
}

interface StoredEdgeRow {
  source: string;
  target: string;
  type: string;
  direction: string;
  weight: number | null;
  metadata: string | null;
}

function storedRows(db: Database, filePath: string): { nodes: StoredNodeRow[]; edges: StoredEdgeRow[] } {
  const nodes = db.prepare(`
    SELECT id, file_path, line_start, line_end, summary, documentation, tags
    FROM nodes WHERE file_path = ? ORDER BY id
  `).all(filePath) as StoredNodeRow[];
  const edges = db.prepare(`
    SELECT e.source, e.target, e.type, e.direction, e.weight, e.metadata
    FROM edges e JOIN nodes n ON n.id = e.source
    WHERE n.file_path = ? ORDER BY e.source, e.target, e.type, e.direction
  `).all(filePath) as StoredEdgeRow[];
  return { nodes, edges };
}

function nodeDataEqual(stored: StoredNodeRow, fresh: {
  lineStart?: number;
  lineEnd?: number;
  summary?: string;
  documentation?: unknown;
  tags?: string[];
}): boolean {
  const storedSpan = stored.line_start === null || stored.line_end === null ? null : stored.line_end - stored.line_start;
  const freshSpan = fresh.lineStart === undefined || fresh.lineEnd === undefined ? null : fresh.lineEnd - fresh.lineStart;
  const documentation = fresh.documentation ? JSON.stringify(fresh.documentation) : null;
  const tags = fresh.tags ? JSON.stringify(fresh.tags) : null;
  return storedSpan === freshSpan
    && stored.summary === (fresh.summary ?? null)
    && stored.documentation === documentation
    && stored.tags === tags;
}

function safeDiskPath(projectRoot: string, filePath: string): boolean {
  try {
    const stats = lstatSync(filePath);
    if (stats.isSymbolicLink() || !stats.isFile()) return false;
    const realRoot = realpathSync(projectRoot);
    const realFile = realpathSync(filePath);
    const rel = relative(realRoot, realFile);
    return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
  } catch {
    return false;
  }
}

function safeHumanPath(path: string): string {
  return path.replace(/[\u0000-\u001f\u007f-\u009f]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

function symlinkIsCurrent(db: Database, filePath: string): boolean {
  try {
    const stats = statSync(filePath);
    if (!stats.isFile()) return false;
    const stored = db.prepare("SELECT modified_at, size FROM files WHERE path = ?").get(filePath) as
      | { modified_at: number; size: number }
      | undefined;
    return stored !== undefined && Math.floor(stats.mtimeMs) === stored.modified_at && stats.size === stored.size;
  } catch {
    return false;
  }
}

function nullCounts(file: DiffFile, reason: "scan-current" | "over-budget" | "unsafe-path"): void {
  file.nodes = { added: null, removed: null, changed: null };
  file.edges = { added: null, removed: null };
  file.deltaReason = reason;
}

function classifyFiles(db: Database, projectRoot: string, files: DiffFile[]): { unknown: number; totals: DiffTotals; warnings: string[] } {
  const rowsByPath = new Map<string, ReturnType<typeof storedRows>>();
  let unknown = 0;
  const unsafePaths: string[] = [];
  const parseFiles = new Set<string>();
  let staleCount = 0;
  const overBudget: string[] = [];

  for (const file of files) {
    const absolutePath = resolve(projectRoot, file.path);
    const stored = storedRows(db, absolutePath);
    rowsByPath.set(file.path, stored);
    let onDisk = false;
    try {
      lstatSync(absolutePath);
      onDisk = true;
    } catch {
      // Treat broken links as present so the unsafe-path rule can classify them.
    }
    if (!onDisk && stored.nodes.length === 0) {
      unknown++;
      continue;
    }
    file.status = onDisk ? (stored.nodes.length > 0 ? "modified" : "added") : "removed";
    if (!onDisk) {
      file.nodes = { added: 0, removed: stored.nodes.length, changed: 0 };
      file.edges = { added: 0, removed: stored.edges.length };
      continue;
    }
    let symbolicLink = false;
    try {
      symbolicLink = lstatSync(absolutePath).isSymbolicLink();
    } catch {
      // A path that disappears during classification is unsafe to parse.
    }
    if (file.status === "modified") {
      const current = symbolicLink
        ? symlinkIsCurrent(db, absolutePath)
        : safeDiskPath(projectRoot, absolutePath) && isFileStale(db, absolutePath) === "current";
      if (current) {
        nullCounts(file, "scan-current");
        continue;
      }
    }
    if (!safeDiskPath(projectRoot, absolutePath)) {
      nullCounts(file, "unsafe-path");
      unsafePaths.push(file.path);
      continue;
    }
    if (file.status === "modified") {
      if (staleCount >= DIFF_PARSE_BUDGET) {
        nullCounts(file, "over-budget");
        overBudget.push(file.path);
        continue;
      }
      staleCount++;
    }
    parseFiles.add(absolutePath);
  }
  for (let index = files.length - 1; index >= 0; index--) {
    if (files[index]!.status === undefined) files.splice(index, 1);
  }

  const filesByAbsolutePath = new Map(files.map((file) => [resolve(projectRoot, file.path), file]));
  const changedForClosure = [...parseFiles].map((path) => ({
    path,
    kind: filesByAbsolutePath.get(path)?.status === "added" ? "added" as const : "edited" as const,
  }));
  const closure = discoverIncrementalClosure(db, changedForClosure, DIFF_CLOSURE_BUDGET, projectRoot);
  if (!closure.withinBudget) {
    throw new DiffBudgetError(`diff budget exceeded: 2000 files, depth 3, 1000 relationship owners (${closure.unsafeReason ?? "closure limit"})`);
  }

  const selected = new Set(parseFiles);
  for (const path of closure.scannedFiles) {
    if (!selected.has(path) && safeDiskPath(projectRoot, path)) selected.add(path);
  }
  if (selected.size > 0) {
    const configPath = resolve(projectRoot, "tsconfig.json");
    const project = existsSync(configPath)
      ? new Project({ tsConfigFilePath: configPath, skipAddingFilesFromTsConfig: true })
      : new Project();
    for (const path of [...selected].sort()) {
      if (safeDiskPath(projectRoot, path)) project.addSourceFileAtPath(path);
    }
    const snapshot = scanProject(project);
    const freshNodesByPath = new Map<string, typeof snapshot.nodes>();
    const freshNodePath = new Map(snapshot.nodes.map((node) => [node.id, node.filePath]));
    for (const node of snapshot.nodes) {
      const list = freshNodesByPath.get(node.filePath) ?? [];
      list.push(node);
      freshNodesByPath.set(node.filePath, list);
    }
    const freshEdgesByPath = new Map<string, typeof snapshot.edges>();
    for (const edge of snapshot.edges) {
      const sourcePath = freshNodePath.get(edge.source);
      if (!sourcePath) continue;
      const list = freshEdgesByPath.get(sourcePath) ?? [];
      list.push(edge);
      freshEdgesByPath.set(sourcePath, list);
    }
    for (const file of files) {
      if (!file.status || file.deltaReason || file.status === "removed") continue;
      const abs = resolve(projectRoot, file.path);
      if (!parseFiles.has(abs)) continue;
      const stored = rowsByPath.get(file.path)!;
      const oldNodes = new Map(stored.nodes.map((node) => [node.id, node]));
      const newNodes = freshNodesByPath.get(abs) ?? [];
      const newNodeMap = new Map(newNodes.map((node) => [node.id, node]));
      let added = 0;
      let removed = 0;
      let changed = 0;
      for (const node of newNodes) {
        const previous = oldNodes.get(node.id);
        if (!previous) added++;
        else if (!nodeDataEqual(previous, node)) changed++;
      }
      for (const node of stored.nodes) if (!newNodeMap.has(node.id)) removed++;
      const oldEdgeKeys = new Set(stored.edges.map((edge) => edgeKey(edge)));
      const newEdgeKeys = new Set((freshEdgesByPath.get(abs) ?? []).map((edge) => edgeKey({
        source: edge.source,
        target: edge.target,
        type: edge.type,
        direction: edge.direction,
        weight: edge.weight,
        metadata: edge.metadata,
      })));
      let edgeAdded = 0;
      let edgeRemoved = 0;
      for (const key of newEdgeKeys) if (!oldEdgeKeys.has(key)) edgeAdded++;
      for (const key of oldEdgeKeys) if (!newEdgeKeys.has(key)) edgeRemoved++;
      file.nodes = { added, removed, changed };
      file.edges = { added: edgeAdded, removed: edgeRemoved };
    }
  }
  const skippedFiles = [...new Set(overBudget)].sort();
  const warnings: string[] = [];
  if (skippedFiles.length > 0) warnings.push(`Diff parse budget ${DIFF_PARSE_BUDGET} exceeded; over-budget skipped: ${skippedFiles.map(safeHumanPath).join(", ")}`);
  for (const path of unsafePaths.sort()) {
    warnings.push(`Diff skipped unsafe path: ${safeHumanPath(path)}`);
  }

  const totals: DiffTotals = {
    nodes: { added: 0, removed: 0, changed: 0 },
    edges: { added: 0, removed: 0 },
  };
  for (const file of files) {
    if (!file.nodes || !file.edges || file.nodes.added === null || file.nodes.removed === null
      || file.nodes.changed === null || file.edges.added === null || file.edges.removed === null) continue;
    totals.nodes.added += file.nodes.added;
    totals.nodes.removed += file.nodes.removed;
    totals.nodes.changed += file.nodes.changed;
    totals.edges.added += file.edges.added;
    totals.edges.removed += file.edges.removed;
  }
  return { unknown, totals, warnings };
}

function shellQuote(value: string): string {
  return `'${safeHumanPath(value).replace(/'/g, "'\\''")}'`;
}

function blastRadius(
  db: Database,
  projectRoot: string,
  files: DiffFile[],
  depth: number,
  scope: string | undefined,
): BlastRadiusEntry[] {
  const reachTableReady = files.some((file) => file.status !== "added") && canUseReachTable(db, depth);
  return files.map((file) => {
    const dependents = file.status === "added" ? [] : computeAffected(db, [resolve(projectRoot, file.path)], {
      depth,
      testsOnly: false,
      filter: undefined,
      projectRoot,
      reachTableReady,
    })
      .map((entry) => entry.path.replace(/^\.\//, ""))
      .filter((path) => path !== file.path && (scope === undefined || path.startsWith(scope)))
      .map((path) => ({ path, group: isTestFile(path) ? "test" as const : "source" as const }))
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    return { file: file.path, dependentCount: dependents.length, dependents };
  }).sort((a, b) => b.dependentCount - a.dependentCount || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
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
  let classified: ReturnType<typeof classifyFiles>;
  try {
    classified = classifyFiles(db, projectRoot, report.files);
  } catch (error) {
    if (error instanceof DiffBudgetError) {
      return { output: "", error: error.message, exitCode: ExitCode.Ambiguous };
    }
    throw error;
  }
  report.unknown = classified.unknown;
  report.totals = classified.totals;
  const warnings = classified.warnings.slice();
  let effectiveDepth = args.depth ?? 1;
  if (effectiveDepth > 10) {
    effectiveDepth = 10;
    warnings.push("Diff depth exceeds 10; clamped to 10.");
  }
  const staleFiles: DiffFile[] = [];
  const currentFiles: DiffFile[] = [];
  for (const file of report.files) {
    if (file.status !== "modified") continue;
    if (file.deltaReason === "unsafe-path") continue;
    if (file.deltaReason === "scan-current") {
      currentFiles.push(file);
    } else if (file.deltaReason === "over-budget") {
      staleFiles.push(file);
      warnings.push(`Diff stale file ${safeHumanPath(file.path)}; counts: nodes added null, removed null, changed null; edges added null, removed null. The graph may miss other changes. Refresh with repo-graph update ${shellQuote(args.dbPath)} ${shellQuote(resolve(projectRoot, file.path))}.`);
    } else if (typeof file.nodes?.added === "number" && typeof file.nodes.removed === "number"
      && typeof file.nodes.changed === "number" && typeof file.edges?.added === "number"
      && typeof file.edges.removed === "number") {
      staleFiles.push(file);
      const nodes = file.nodes!;
      const edges = file.edges!;
      warnings.push(`Diff stale file ${safeHumanPath(file.path)}; counts: nodes added ${nodes.added}, removed ${nodes.removed}, changed ${nodes.changed}; edges added ${edges.added}, removed ${edges.removed}. The graph may miss other changes. Refresh with repo-graph update ${shellQuote(args.dbPath)} ${shellQuote(resolve(projectRoot, file.path))}.`);
    }
  }
  if (currentFiles.length > 0) {
    const paths = currentFiles.map((file) => safeHumanPath(file.path)).join(", ");
    warnings.push(`Diff scan-current files ${paths}; counts are null. Refresh with repo-graph update ${shellQuote(args.dbPath)} ${currentFiles.map((file) => shellQuote(resolve(projectRoot, file.path))).join(" ")}.`);
  }
  for (const warning of warnings) console.error(warning);
  report.blastRadius = blastRadius(db, projectRoot, report.files, effectiveDepth, args.scope);
  report.depth = effectiveDepth;
  if (args.scope !== undefined) report.scope = args.scope;
  report.warnings = warnings;
  return {
    output: args.json ? JSON.stringify(report) : formatHuman(report),
    exitCode: args.strict && staleFiles.length > 0 ? ExitCode.NotFound : ExitCode.Success,
  };
}
