import { Database } from "bun:sqlite";
import { resolve, isAbsolute, relative } from "path";
import { getProjectRoot } from "./meta";
import { toRelativePath } from "./paths";
import { canUseReachTable, reachRoutes, readReachDerivations, readReachSources } from "./reach";
import { checkMemoryBudget } from "./memory-guard";
import type { MemoryBudgetOptions } from "./memory-guard";
import {
  type AffectedOutput,
  type AffectedGroup,
  type AffectedFileEntry,
  ExitCode,
  IMPACT_TRAVERSAL_EDGE_TYPES,
  AFFECTED_GROUP_NAMES,
} from "./contract";

/**
 * Public output of a single `runAffected` invocation. `output` is the
 * human-readable text or serialized JSON string.
 */
export interface AffectedResult {
  output: string;
  exitCode: ExitCodeValue;
}

type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

interface AffectedOptions {
  depth?: number;
  testsOnly?: boolean;
  filter?: string;
  projectRoot?: string;
  memory?: MemoryBudgetOptions;
  json?: boolean;
  /** When true, the `files` argument is treated as newline-delimited
   * stdin content. */
  stdin?: boolean;
  /** Optional pre-read stdin content (testable replacement for
   * reading from `process.stdin`). */
  stdinData?: string;
}

/**
 * Normalize a user-supplied file path against `projectRoot`. Returns
 * the absolute form when the path resolves inside the tree; returns
 * `null` when the path escapes `projectRoot` or cannot be resolved.
 *
 * This is a path-traversal guard: a path like `../../../etc/passwd`
 * must not slip through unchecked.
 */
function normalizeInputPath(raw: string, projectRoot: string): string | null {
  if (!isAbsolute(raw)) {
    raw = resolve(projectRoot, raw);
  }
  const resolved = resolve(raw);
  const rel = relative(projectRoot, resolved);
  // A path that escapes starts with ".." or is exactly ""
  if (rel.startsWith("..") || rel === "") return null;
  return resolved;
}

/**
 * Run the `affected` command over the given changed files.
 *
 * @param db Graph database to traverse.
 * @param files Changed file paths or stdin-derived paths.
 * @param options Traversal, filtering, and output options.
 * @returns Structured text or JSON output with the process exit code.
 */
export function runAffected(
  db: Database,
  files: string[],
  options: AffectedOptions = {}
): AffectedResult {
  const projectRoot = options.projectRoot ?? getProjectRoot(db);
  const depth = options.depth ?? 3;
  const testsOnly = options.testsOnly ?? false;
  const filter = options.filter;

  // Resolve stdin input if requested
  let rawInputFiles = files;
  if (options.stdin) {
    const data = options.stdinData ?? "";
    rawInputFiles = data
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
  }

  // Path-traversal guard: normalize every path against projectRoot.
  // Paths that escape the project tree are silently dropped so they
  // never reach the SQL layer or the output payload.
  const skipped: string[] = [];
  const inputFiles: string[] = [];
  if (projectRoot) {
    for (const raw of rawInputFiles) {
      const normalized = normalizeInputPath(raw, projectRoot);
      if (normalized) {
        inputFiles.push(normalized);
      } else {
        skipped.push(raw);
      }
    }
  } else {
    inputFiles.push(...rawInputFiles);
  }
  if (skipped.length > 0 && !options.json) {
    console.error(`Skipped ${skipped.length} path(s) outside project root: ${skipped.slice(0, 5).join(", ")}${skipped.length > 5 ? "..." : ""}`);
  }

  const changedFiles = inputFiles.slice().sort();
  const displayChangedFiles = projectRoot
    ? changedFiles.map((p) => toRelativePath(p, projectRoot)).sort()
    : changedFiles.slice().sort();

  const affected = computeAffected(db, changedFiles, {
    depth,
    testsOnly,
    filter,
    projectRoot,
    memory: options.memory,
  });

  const output: AffectedOutput = {
    changedFiles: displayChangedFiles,
    affected,
    truncated: false,
    testsOnly,
  };

  if (options.json) {
    return {
      output: JSON.stringify(output),
      exitCode: ExitCode.Success,
    };
  }
  return {
    output: formatAffectedText(output),
    exitCode: ExitCode.Success,
  };
}

/**
 * Format affected-file results as human-readable text.
 *
 * @param result Structured affected-file output.
 * @returns Formatted command output.
 */
export function formatAffectedText(result: AffectedOutput): string {
  const lines: string[] = [];
  lines.push("Affected files");
  lines.push("===============");
  lines.push(`Changed (${result.changedFiles.length}):`);
  for (const c of result.changedFiles) lines.push(`  ${c}`);
  lines.push("");

  const byGroup: Record<AffectedGroup, AffectedFileEntry[]> = {
    tests: [],
    routes: [],
    components: [],
    dataAccess: [],
    other: [],
  };
  for (const a of result.affected) byGroup[a.group].push(a);

  for (const groupName of AFFECTED_GROUP_NAMES) {
    const items = byGroup[groupName];
    if (items.length === 0) continue;
    lines.push(`${groupName} (${items.length}):`);
    for (const item of items) {
      lines.push(`  ${item.path}`);
    }
    lines.push("");
  }

  if (result.affected.length === 0) {
    lines.push("(no affected files)");
  }
  return lines.join("\n");
}

// ── Internal helpers ───────────────────────────────────────────────────────

interface ComputeOptions {
  depth: number;
  testsOnly: boolean;
  filter: string | undefined;
  projectRoot: string | undefined;
  memory?: MemoryBudgetOptions;
  reachTableReady?: boolean;
}

/**
 * Compute files that depend on the supplied changed files.
 *
 * @param db Graph database to traverse.
 * @param changedFiles Absolute or database file paths used as seeds.
 * @param opts Traversal, filtering, and project-root options.
 * @returns Distinct dependent files with their existing affected groups.
 */
export function computeAffected(
  db: Database,
  changedFiles: string[],
  opts: ComputeOptions
): AffectedFileEntry[] {
  if (changedFiles.length === 0) return [];
  // For each changed file, run a reverse traversal over edges where
  // the changed file's nodes are the target. Collect every distinct
  // file that depends on it (directly or transitively).
  const placeholders = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  const useReach = opts.reachTableReady ?? canUseReachTable(db, opts.depth);
  const seen = new Map<string, AffectedFileEntry>();

  for (const changed of changedFiles) {
    // Resolve the file node id(s) — the change can be a path that
    // matches one or more node rows (e.g. a file node plus its
    // symbol nodes).
    const fileNodeRows = db
      .prepare(
        "SELECT id, file_path, type FROM nodes WHERE file_path = ? OR id = ?"
      )
      .all(changed, `file:${changed}`) as Array<{
      id: string;
      file_path: string;
      type: string;
    }>;
    const seedNodeIds = new Set<string>(fileNodeRows.map((r) => r.id));
    if (seedNodeIds.size === 0) {
      // Even if no exact row matches, surface the changed file path
      // as an unknown / "other" entry so the caller knows we saw it.
      const entry = makeAffectedEntry(db, changed, opts);
      if (entry && (!opts.testsOnly || entry.group === "tests")) {
        seen.set(changed, entry);
      }
      continue;
    }

    const seedList = Array.from(seedNodeIds);
    if (useReach) {
      const fromReach = new Map<string, AffectedFileEntry>();
      if (emitReachAffected(db, seedList, fileNodeRows, opts, fromReach)) {
        mergeAffectedEntries(seen, fromReach);
        continue;
      }
      // Inconsistent reach rows: answer this file from the real edges.
    }

    // Recursive walk: from each seed, follow incoming edges over
    // IMPACT_TRAVERSAL_EDGE_TYPES up to `depth` hops, collecting
    // every distinct file_path. The outer ORDER BY canonicalizes
    // provenance order (shortest first, then byte order) so the reach
    // index, which stores the same route set, reproduces these rows
    // byte for byte. Recursive CTE evaluation already yields this
    // order on current databases; the clause pins it against plan or
    // insertion drift.
    const sql = `
      WITH RECURSIVE upstream(id, depth, path) AS (
        SELECT id, 0, id FROM nodes WHERE id IN (${seedList.map(() => "?").join(",")})
        UNION ALL
        SELECT e.source, u.depth + 1, u.path || ' ← ' || e.source
        FROM edges e
        JOIN upstream u ON e.target = u.id
        WHERE u.depth < ?
          AND e.type IN (${placeholders})
      )
      SELECT file_path, path FROM (
        SELECT DISTINCT n.file_path AS file_path, u.path AS path, u.depth AS depth
        FROM upstream u
        JOIN nodes n ON n.id = u.id
        WHERE n.type = 'file' AND u.depth = ?
      )
      ORDER BY depth, path
    `;
    for (let depthLevel = 1; depthLevel <= opts.depth; depthLevel += 1) {
      checkMemoryBudget("affected-depth", opts.memory);
      const rows = db
        .prepare(sql)
        .all(
          ...seedList,
          depthLevel,
          ...IMPACT_TRAVERSAL_EDGE_TYPES,
          depthLevel
        ) as Array<{ file_path: string; path: string }>;

      for (const row of rows) {
        const entry = makeAffectedEntry(db, row.file_path, opts, row.path);
        if (!entry) continue;
        if (opts.testsOnly && entry.group !== "tests") continue;
        if (opts.filter && !matchesGlob(row.file_path, opts.filter)) continue;
        const existing = seen.get(entry.path);
        if (!existing) {
          seen.set(entry.path, entry);
        } else if (entry.paths.length > 0) {
          for (const p of entry.paths) existing.paths.push(p);
        }
      }
    }
  }

  // Sort for determinism — by group order then by path.
  const groupOrder: Record<AffectedGroup, number> = {
    tests: 0,
    routes: 1,
    components: 2,
    dataAccess: 3,
    other: 4,
  };
  canonicalizeProvenance(seen);
  return Array.from(seen.values()).sort((a, b) => {
    const ga = groupOrder[a.group];
    const gb = groupOrder[b.group];
    if (ga !== gb) return ga - gb;
    return a.path.localeCompare(b.path);
  });
}

/**
 * Separator joining node ids inside one provenance path string.
 * Matches the `u.path || ' ← ' || e.source` concatenation in the BFS.
 */
const PROVENANCE_SEPARATOR = " ← ";

/**
 * Sort every entry's provenance paths by (length, path) and drop
 * duplicate sequences. The BFS emits rows in traversal order; the
 * reach path emits them per pair. Both orders coincide with this
 * canonical order on the same route set, so the two agree byte for
 * byte. Idempotent: already-canonical input is unchanged.
 *
 * @param seen Affected entries keyed by display path.
 * @returns Nothing.
 */
function canonicalizeProvenance(seen: Map<string, AffectedFileEntry>): void {
  for (const entry of seen.values()) {
    const ranked = entry.paths.map((path) => ({ path, key: path.join(PROVENANCE_SEPARATOR) }));
    ranked.sort((a, b) =>
      a.path.length - b.path.length || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    );
    const deduped: string[][] = [];
    for (const item of ranked) {
      if (deduped.length === 0 || deduped[deduped.length - 1].join(PROVENANCE_SEPARATOR) !== item.key) {
        deduped.push(item.path);
      }
    }
    entry.paths = deduped;
  }
}

/**
 * Emit affected-file entries from the reach table without reading edges.
 *
 * Every stored derivation of every (file source → seed) pair becomes one
 * provenance path, so multi-route pairs report each route exactly like
 * the BFS. Seed files that reach themselves through a dependency cycle
 * additionally report the cyclic paths.
 *
 * @param db Graph database to inspect.
 * @param seedList Changed-file seed node ids.
 * @param fileNodeRows Seed file and symbol node rows.
 * @param opts Traversal, filtering, and output options.
 * @param seen Affected entries for this changed file; filled only in part
 *   when the reach rows are inconsistent.
 * @returns False when a stored pair has no real route, so the caller must
 *   answer from the BFS instead.
 */
function emitReachAffected(
  db: Database,
  seedList: string[],
  fileNodeRows: Array<{ id: string; file_path: string; type: string }>,
  opts: ComputeOptions,
  seen: Map<string, AffectedFileEntry>
): boolean {
  const derivations: ReturnType<typeof readReachDerivations> = [];
  for (let depthLevel = 1; depthLevel <= opts.depth; depthLevel += 1) {
    checkMemoryBudget("affected-depth", opts.memory);
    derivations.push(
      ...readReachDerivations(db, seedList, depthLevel)
        .filter((row) => row.depth === depthLevel),
    );
  }
  if (derivations.length === 0) return true;
  const sourceIds = [...new Set(derivations.map((row) => row.source))].sort();
  const fileOf = new Map<string, string>();
  const fileRows = db
    .prepare(`SELECT id, file_path FROM nodes WHERE id IN (${sourceIds.map(() => "?").join(",")}) AND type = 'file'`)
    .all(...sourceIds) as Array<{ id: string; file_path: string }>;
  for (const row of fileRows) fileOf.set(row.id, row.file_path);

  const pushSeedFirst = (filePath: string, seedFirstPath: string[]): void => {
    const entry = makeAffectedEntry(db, filePath, opts, seedFirstPath.join(PROVENANCE_SEPARATOR));
    if (!entry) return;
    if (opts.testsOnly && entry.group !== "tests") return;
    if (opts.filter && !matchesGlob(filePath, opts.filter)) return;
    const existing = seen.get(entry.path);
    if (!existing) {
      seen.set(entry.path, entry);
    } else if (entry.paths.length > 0) {
      for (const path of entry.paths) existing.paths.push(path);
    }
  };

  for (const row of derivations) {
    const filePath = fileOf.get(row.source);
    if (!filePath) continue;
    const routes = reachRoutes(db, row.source, row.target, row.depth, row.extraMids, opts.depth);
    if (routes.length === 0) return false;
    for (const dependencyPath of routes) {
      pushSeedFirst(filePath, dependencyPath.slice().reverse());
    }
  }

  return emitReachSelfPaths(db, fileNodeRows, opts, derivations, pushSeedFirst);
}

/**
 * Merge entries from one changed file into the accumulated entries.
 *
 * @param seen Entries accumulated across changed files.
 * @param incoming Entries produced for one changed file.
 * @returns Nothing.
 */
function mergeAffectedEntries(
  seen: Map<string, AffectedFileEntry>,
  incoming: Map<string, AffectedFileEntry>
): void {
  for (const entry of incoming.values()) {
    const existing = seen.get(entry.path);
    if (!existing) {
      seen.set(entry.path, entry);
    } else {
      for (const path of entry.paths) existing.paths.push(path);
    }
  }
}

/**
 * Report changed files that reach themselves through a dependency cycle.
 *
 * A cyclic path `[s, ..., s]` of `aLen + bLen <= depth` edges combines a
 * forward derivation `A = [s, ..., m]` of `(s, m)` with a forward
 * derivation `B = [m, ..., s]` of `(m, s)` as `reverse(B) ++
 * reverse(A).tail`. Graphs with a file self-loop never reach this code:
 * the validity marker refuses reach reads for them.
 *
 * @param db Graph database to inspect.
 * @param fileNodeRows Seed file and symbol node rows.
 * @param opts Traversal, filtering, and output options.
 * @param derivations Reach rows with targets in the seed set.
 * @param pushSeedFirst Entry sink taking seed-first provenance paths.
 * @returns False when a stored pair has no real route.
 */
function emitReachSelfPaths(
  db: Database,
  fileNodeRows: Array<{ id: string; file_path: string; type: string }>,
  opts: ComputeOptions,
  derivations: Array<{ source: string; target: string; depth: number; extraMids: string[] | null }>,
  pushSeedFirst: (filePath: string, seedFirstPath: string[]) => void
): boolean {
  const fileSeeds = fileNodeRows.filter((row) => row.type === "file");
  if (fileSeeds.length === 0) return true;
  const seedSet = new Set(fileSeeds.map((row) => row.id));
  const backward = derivations.filter((row) => seedSet.has(row.target));
  if (backward.length === 0) return true;
  const forward = readReachSources(db, [...seedSet], opts.depth);
  if (forward.length === 0) return true;
  const fileOfSeed = new Map(fileSeeds.map((row) => [row.id, row.file_path] as const));
  const backwardBySeed = new Map<string, typeof backward>();
  for (const row of backward) {
    const list = backwardBySeed.get(row.target) ?? [];
    list.push(row);
    backwardBySeed.set(row.target, list);
  }
  const forwardByPair = new Map<string, typeof forward>();
  for (const row of forward) {
    const key = `${row.source}\u0000${row.target}`;
    const list = forwardByPair.get(key) ?? [];
    list.push(row);
    forwardByPair.set(key, list);
  }
  for (const seed of seedSet) {
    const incoming = backwardBySeed.get(seed) ?? [];
    for (const back of incoming) {
      const middle = back.source;
      if (middle === seed) continue;
      const outward = forwardByPair.get(`${seed}\u0000${middle}`) ?? [];
      for (const fwd of outward) {
        const aRoutes = reachRoutes(db, fwd.source, fwd.target, fwd.depth, fwd.extraMids, opts.depth);
        const bRoutes = reachRoutes(db, back.source, back.target, back.depth, back.extraMids, opts.depth);
        if (aRoutes.length === 0 || bRoutes.length === 0) return false;
        for (const a of aRoutes) {
          for (const b of bRoutes) {
            if (a.length - 1 + (b.length - 1) > opts.depth) continue;
            if (a.length - 1 + (b.length - 1) < 2) continue;
            pushSeedFirst(fileOfSeed.get(seed) ?? seed, [...b].reverse().concat([...a].reverse().slice(1)));
          }
        }
      }
    }
  }
  return true;
}

function makeAffectedEntry(
  _db: Database,
  filePath: string,
  opts: ComputeOptions,
  provenancePath?: string
): AffectedFileEntry | null {
  const projectRoot = opts.projectRoot;
  const displayPath = projectRoot
    ? toRelativePath(filePath, projectRoot)
    : filePath;
  const group = classifyFile(filePath);
  const entry: AffectedFileEntry = {
    path: displayPath,
    group,
    paths: provenancePath ? [provenancePath.split(" ← ")] : [],
  };
  return entry;
}

/**
 * Classify a file into one of the affected-file buckets.
 *
 * @param filePath File path to classify.
 * @returns The matching affected-file group.
 */
export function classifyFile(filePath: string): AffectedGroup {
  if (isTestFile(filePath)) return "tests";
  if (isRouteFile(filePath)) return "routes";
  if (isComponentFile(filePath)) return "components";
  if (isDataAccessFile(filePath)) return "dataAccess";
  return "other";
}

/**
 * Classify a path as a test file using anchored directory and suffix rules.
 *
 * @param filePath File path to inspect.
 * @returns Whether the path identifies a test file.
 */
export function isTestFile(filePath: string): boolean {
  return /(?:^|\/)(?:__tests__|e2e|playwright)\//.test(filePath) ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(filePath);
}

/**
 * Classify a path as an application route file.
 *
 * @param filePath File path to inspect.
 * @returns Whether the path identifies a route file.
 */
export function isRouteFile(filePath: string): boolean {
  return /\/app\/.*\/(?:page|layout|route|loading|error|not-found)\.[jt]sx?$/.test(filePath) ||
    /\/pages\/.*\.[jt]sx?$/.test(filePath) ||
    /\/api\/.*\.(?:ts|tsx|js|jsx)$/.test(filePath);
}

/**
 * Classify a path as a React component file.
 *
 * @param filePath File path to inspect.
 * @returns Whether the path identifies a component file.
 */
export function isComponentFile(filePath: string): boolean {
  return /\/components?\//.test(filePath) && /\.[jt]sx?$/.test(filePath);
}

/**
 * Classify a path as a database or data-access file.
 *
 * @param filePath File path to inspect.
 * @returns Whether the path identifies a data-access file.
 */
export function isDataAccessFile(filePath: string): boolean {
  return /\/db\//.test(filePath) ||
    /\/models?\//.test(filePath) ||
    /\/repositories?\//.test(filePath) ||
    /\/queries\.[jt]sx?$/.test(filePath);
}

/** Minimal glob match (supports `*` and trailing `*`). */
function matchesGlob(path: string, pattern: string): boolean {
  if (!pattern) return true;
  const re = new RegExp(
    "^" +
      pattern
        .replace(/[.+^${}()|[\]\\]/g, "\\$&")
        .replace(/\*/g, ".*") +
      "$"
  );
  return re.test(path);
}
