import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "fs";
import { basename, dirname, join, resolve } from "path";
import { tmpdir } from "os";
import { Database } from "bun:sqlite";
import { Project, ts } from "ts-morph";
import {
  addPlaceholderNodes,
  compareGraphNodes,
  extractProjectGraph,
  finalizeProjectGraph,
  type DeferredCallSite,
  type ImportBinding,
  type ModuleResolver,
  type ProjectGraphFragment,
  type ScanStageDiagnostic,
  type SymbolLookupEntry,
} from "./scanner-core";
import type { GraphEdge, GraphNode } from "./contract";
import type { GraphSnapshot } from "./persistence";

const SKIP_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  ".next",
  ".turbo",
  "out",
  "coverage",
]);
const MAX_SOURCE_FILES_PER_BATCH = 32;


/** One deterministic TypeScript configuration batch. */
export interface ProjectBatch {
  tsConfigPath: string;
  filePaths: string[];
  compilerOptions: ts.CompilerOptions;
}

/** Complete AST-free plan for a package-batched scan. */
export interface ProjectBatchPlan {
  projectRoot: string;
  tsConfigPaths: string[];
  filePaths: string[];
  packageMap: Map<string, string>;
  batches: ProjectBatch[];
}

/** Timing and memory evidence captured after one batch extraction. */
export interface BatchScanDiagnostic {
  tsConfigPath: string;
  fileCount: number;
  batchIndex: number;
  batchCount: number;
  elapsedMs: number;
  rssBytes: number;
}

/** Scanner stage diagnostic enriched with optional batch ownership. */
export interface BatchedStageDiagnostic extends ScanStageDiagnostic {
  tsConfigPath?: string;
  batchIndex?: number;
  batchCount?: number;
}

/** Result of scanning all TypeScript configuration boundaries sequentially. */
export interface BatchedProjectScan {
  snapshot: GraphSnapshot;
  filePaths: string[];
  tsConfigPaths: string[];
  maxActiveProjects: number;
  diagnostics: BatchScanDiagnostic[];
  stageDiagnostics: BatchedStageDiagnostic[];
}

/** Optional lifecycle hooks used to verify sequential Project ownership. */
export interface BatchedScanHooks {
  onProjectOpened?: (tsConfigPath: string, activeProjects: number) => void;
  onProjectReleased?: (tsConfigPath: string, activeProjects: number) => void;
  onBatchCompleted?: (diagnostic: BatchScanDiagnostic) => void;
  onStageCompleted?: (diagnostic: BatchedStageDiagnostic) => void;
}

/** Options for a batched scan, including an exact configuration set. */
export interface BatchedScanOptions extends BatchedScanHooks {
  /** TypeScript configurations to scan, instead of discovering all under the root. */
  tsConfigPaths?: readonly string[];
}

interface ParsedConfig {
  tsConfigPath: string;
  directory: string;
  filePaths: string[];
  compilerOptions: ts.CompilerOptions;
}

function discoverTsConfigs(root: string): string[] {
  const results: string[] = [];
  const walk = (directory: string): void => {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (SKIP_DIRECTORIES.has(entry.name)) continue;
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name === "tsconfig.json") results.push(resolve(path));
    }
  };
  walk(root);
  return results.sort();
}

function diagnosticText(diagnostic: ts.Diagnostic): string {
  return ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
}

function parseConfig(tsConfigPath: string): ParsedConfig {
  const read = ts.readConfigFile(tsConfigPath, ts.sys.readFile);
  if (read.error) {
    throw new Error(diagnosticText(read.error));
  }
  const directory = dirname(tsConfigPath);
  const parsed = ts.parseJsonConfigFileContent(
    read.config,
    ts.sys,
    directory,
    undefined,
    tsConfigPath,
  );
  const errors = parsed.errors.filter((diagnostic) => diagnostic.code !== 18003);
  if (errors.length > 0) {
    throw new Error(errors.map(diagnosticText).join("; "));
  }
  const filePaths = parsed.fileNames
    .map((filePath) => resolve(filePath))
    .filter((filePath) => /\.[cm]?[jt]sx?$/.test(filePath))
    .sort();
  return {
    tsConfigPath,
    directory,
    filePaths: Array.from(new Set(filePaths)),
    compilerOptions: parsed.options,
  };
}

function directoryDepth(path: string): number {
  return resolve(path).split("/").length;
}

/**
 * Add the local import closure that ts-morph loads for a configuration.
 *
 * ts-morph resolves imports of the configured files and adds the local
 * targets, even when they sit outside the configuration include. The
 * closure is found from file text only, so no AST stays in memory.
 *
 * @param config Parsed configuration whose file list is expanded.
 * @returns Sorted configured files and their local import targets.
 */
function expandImportClosure(config: ParsedConfig): string[] {
  const seen = new Set(config.filePaths);
  const queue = [...config.filePaths];
  const canonicalFileName = ts.sys.useCaseSensitiveFileNames
    ? (fileName: string) => fileName
    : (fileName: string) => fileName.toLowerCase();
  const resolutionCache = ts.createModuleResolutionCache(
    config.directory,
    canonicalFileName,
    config.compilerOptions,
  );
  while (queue.length > 0) {
    const filePath = queue.shift() as string;
    let text: string;
    try {
      text = readFileSync(filePath, "utf8");
    } catch {
      continue;
    }
    const info = ts.preProcessFile(text, true, true);
    for (const imported of info.importedFiles) {
      const resolved = ts.resolveModuleName(
        imported.fileName,
        filePath,
        config.compilerOptions,
        ts.sys,
        resolutionCache,
      ).resolvedModule;
      if (!resolved) continue;
      const target = resolve(resolved.resolvedFileName);
      if (target.includes("/node_modules/") || seen.has(target)) continue;
      seen.add(target);
      queue.push(target);
    }
    for (const referenced of info.referencedFiles) {
      const target = resolve(dirname(filePath), referenced.fileName);
      if (seen.has(target) || !existsSync(target)) continue;
      seen.add(target);
      queue.push(target);
    }
  }
  return [...seen].sort();
}

function packageIdForFile(filePath: string, tsConfigPaths: readonly string[]): string {
  let bestPath: string | undefined;
  let bestDepth = -1;
  for (const tsConfigPath of tsConfigPaths) {
    const configDirectory = dirname(tsConfigPath);
    const fileDirectory = dirname(filePath);
    if (
      fileDirectory !== configDirectory
      && !fileDirectory.startsWith(configDirectory + "/")
    ) continue;
    const depth = directoryDepth(configDirectory);
    if (
      depth > bestDepth
      || (depth === bestDepth && tsConfigPath.localeCompare(bestPath ?? "") < 0)
    ) {
      bestPath = tsConfigPath;
      bestDepth = depth;
    }
  }
  return bestPath ? basename(dirname(bestPath)) : "root";
}

function chooseOwner(configs: readonly ParsedConfig[]): ParsedConfig {
  return [...configs].sort((left, right) =>
    directoryDepth(right.directory) - directoryDepth(left.directory)
    || left.tsConfigPath.localeCompare(right.tsConfigPath)
  )[0];
}

/**
 * Plan deterministic, non-overlapping project batches without creating ASTs.
 *
 * An exact configuration list keeps the scope ts-morph loads for those
 * configurations, including their local import closure. Discovery keeps the
 * configured file scope of each package.
 *
 * @param projectRoot Monorepo root containing TypeScript configurations.
 * @param tsConfigPaths Exact configurations to plan; all under the root when omitted.
 * @returns Sorted source ownership, package mapping, and batch definitions.
 * @throws When a discovered TypeScript configuration cannot be parsed.
 */
export function planProjectBatches(
  projectRoot: string,
  tsConfigPaths?: readonly string[],
): ProjectBatchPlan {
  const absoluteRoot = resolve(projectRoot);
  const configPaths = tsConfigPaths
    ? [...tsConfigPaths].map((tsConfigPath) => resolve(tsConfigPath)).sort()
    : discoverTsConfigs(absoluteRoot);
  const configs = configPaths.map((tsConfigPath) => {
    try {
      const config = parseConfig(tsConfigPath);
      return tsConfigPaths
        ? { ...config, filePaths: expandImportClosure(config) }
        : config;
    } catch (error) {
      throw new Error(
        `Could not parse TypeScript configuration ${tsConfigPath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  });
  const claimants = new Map<string, ParsedConfig[]>();
  for (const config of configs) {
    for (const filePath of config.filePaths) {
      const existing = claimants.get(filePath);
      if (existing) existing.push(config);
      else claimants.set(filePath, [config]);
    }
  }

  const ownedByConfig = new Map<string, string[]>();
  for (const [filePath, candidates] of claimants) {
    const owner = chooseOwner(candidates);
    const paths = ownedByConfig.get(owner.tsConfigPath);
    if (paths) paths.push(filePath);
    else ownedByConfig.set(owner.tsConfigPath, [filePath]);
  }
  const batches = configs
    .filter((config) => (ownedByConfig.get(config.tsConfigPath)?.length ?? 0) > 0)
    .flatMap((config) => {
      const ownedFiles = [...(ownedByConfig.get(config.tsConfigPath) ?? [])].sort();
      const chunks: ProjectBatch[] = [];
      for (
        let offset = 0;
        offset < ownedFiles.length;
        offset += MAX_SOURCE_FILES_PER_BATCH
      ) {
        chunks.push({
          tsConfigPath: config.tsConfigPath,
          filePaths: ownedFiles.slice(offset, offset + MAX_SOURCE_FILES_PER_BATCH),
          compilerOptions: config.compilerOptions,
        });
      }
      return chunks;
    })
    .sort((left, right) =>
      left.tsConfigPath.localeCompare(right.tsConfigPath)
      || (left.filePaths[0] ?? "").localeCompare(right.filePaths[0] ?? "")
    );
  const filePaths = Array.from(claimants.keys()).sort();
  const packageMap = new Map(filePaths.map((filePath) => [
    filePath,
    packageIdForFile(filePath, configPaths),
  ]));
  return { projectRoot: absoluteRoot, tsConfigPaths: configPaths, filePaths, packageMap, batches };
}

function createModuleResolver(
  compilerOptions: ts.CompilerOptions,
  plannedFiles: ReadonlySet<string>,
): ModuleResolver {
  const canonicalFileName = ts.sys.useCaseSensitiveFileNames
    ? (fileName: string) => fileName
    : (fileName: string) => fileName.toLowerCase();
  const resolutionCache = ts.createModuleResolutionCache(
    process.cwd(),
    canonicalFileName,
    compilerOptions,
  );
  const memo = new Map<string, string | undefined>();
  return (sourceFilePath, specifier) => {
    const key = `${sourceFilePath}\u0000${specifier}`;
    if (memo.has(key)) return memo.get(key);
    const resolvedModule = ts.resolveModuleName(
      specifier,
      sourceFilePath,
      compilerOptions,
      ts.sys,
      resolutionCache,
    ).resolvedModule;
    const target = resolvedModule
      ? resolve(resolvedModule.resolvedFileName)
      : undefined;
    const result = target && (plannedFiles.has(target) || existsSync(target))
      ? target
      : undefined;
    memo.set(key, result);
    return result;
  };
}

function releaseProject(project: Project): void {
  for (const sourceFile of [...project.getSourceFiles()]) {
    project.removeSourceFile(sourceFile);
  }
}

function forceGarbageCollection(): void {
  const bun = (globalThis as typeof globalThis & {
    Bun?: { gc?: (force?: boolean) => void };
  }).Bun;
  bun?.gc?.(true);
}

function mergeFragment(
  target: ProjectGraphFragment,
  fragment: ProjectGraphFragment,
  includeGraphRows = true,
  includeResolutionRows = true,
): void {
  if (includeGraphRows) {
    target.nodes.push(...fragment.nodes);
    target.edges.push(...fragment.edges);
  }
  if (includeResolutionRows) {
    target.symbolLookups.push(...fragment.symbolLookups);
    target.importBindings.push(...fragment.importBindings);
    target.deferredCalls.push(...fragment.deferredCalls);
  }
  for (const [filePath, count] of Object.entries(fragment.contractUnresolved)) {
    target.contractUnresolved[filePath] = (target.contractUnresolved[filePath] ?? 0) + count;
  }
}

function storeGraphRows(
  db: Database,
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
): void {
  const insertNode = db.prepare("INSERT OR REPLACE INTO scan_nodes (id, file_path, payload) VALUES (?, ?, ?)");
  const insertEdge = db.prepare("INSERT OR REPLACE INTO scan_edges (edge_key, payload) VALUES (?, ?)");
  db.transaction(() => {
    for (const node of nodes) insertNode.run(node.id, node.filePath, JSON.stringify(node));
    for (const edge of edges) {
      const key = `${edge.source}\u0000${edge.target}\u0000${edge.type}\u0000${edge.metadata ?? ""}`;
      insertEdge.run(key, JSON.stringify(edge));
    }
  })();
}

function storeResolutionRows(db: Database, fragment: ProjectGraphFragment): void {
  const insertLookup = db.prepare("INSERT INTO scan_lookups (payload) VALUES (?)");
  const insertBinding = db.prepare("INSERT INTO scan_bindings (payload) VALUES (?)");
  const insertCall = db.prepare("INSERT INTO scan_calls (payload) VALUES (?)");
  db.transaction(() => {
    for (const lookup of fragment.symbolLookups) insertLookup.run(JSON.stringify(lookup));
    for (const binding of fragment.importBindings) insertBinding.run(JSON.stringify(binding));
    for (const call of fragment.deferredCalls) insertCall.run(JSON.stringify(call));
  })();
}

function readResolutionRows(db: Database, target: ProjectGraphFragment): void {
  const lookups = db.prepare("SELECT payload FROM scan_lookups ORDER BY rowid").iterate() as Iterable<{ payload: string }>;
  for (const row of lookups) target.symbolLookups.push(JSON.parse(row.payload) as SymbolLookupEntry);
  const bindings = db.prepare("SELECT payload FROM scan_bindings ORDER BY rowid").iterate() as Iterable<{ payload: string }>;
  for (const row of bindings) target.importBindings.push(JSON.parse(row.payload) as ImportBinding);
  const calls = db.prepare("SELECT payload FROM scan_calls ORDER BY rowid").iterate() as Iterable<{ payload: string }>;
  for (const row of calls) target.deferredCalls.push(JSON.parse(row.payload) as DeferredCallSite);
}

function readGraphRows(db: Database): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  const nodeRows = db.prepare("SELECT payload FROM scan_nodes ORDER BY (file_path = ''), id").iterate() as Iterable<{ payload: string }>;
  for (const row of nodeRows) nodes.push(JSON.parse(row.payload) as GraphNode);
  const edgeRows = db.prepare("SELECT payload FROM scan_edges ORDER BY edge_key").iterate() as Iterable<{ payload: string }>;
  for (const row of edgeRows) edges.push(JSON.parse(row.payload) as GraphEdge);
  return { nodes, edges };
}

/**
 * Scan TypeScript configurations sequentially and resolve calls globally.
 *
 * @param projectRoot Monorepo root containing TypeScript configurations.
 * @param options Optional exact configuration set and lifecycle observers.
 * @returns A deterministic graph snapshot and the exact scanned source set.
 * @throws When planning or extracting any batch fails.
 */
export async function scanProjectBatches(
  projectRoot: string,
  options: BatchedScanOptions = {},
): Promise<BatchedProjectScan> {
  const stageDiagnostics: BatchedStageDiagnostic[] = [];
  const emitStage = (
    diagnostic: ScanStageDiagnostic,
    context: Omit<BatchedStageDiagnostic, keyof ScanStageDiagnostic> = {},
  ): void => {
    const enriched = { ...diagnostic, ...context };
    stageDiagnostics.push(enriched);
    options.onStageCompleted?.(enriched);
  };
  const discoveryStarted = performance.now();
  const plan = planProjectBatches(projectRoot, options.tsConfigPaths);
  emitStage({
    stage: "project_discovery",
    elapsedMs: Math.round(performance.now() - discoveryStarted),
    rssBytes: process.memoryUsage().rss,
  });
  const plannedFiles = new Set(plan.filePaths);
  let moduleResolverConfig: string | undefined;
  let moduleResolver: ModuleResolver | undefined;
  const combined: ProjectGraphFragment = {
    nodes: [],
    edges: [],
    symbolLookups: [] as SymbolLookupEntry[],
    importBindings: [] as ImportBinding[],
    deferredCalls: [] as DeferredCallSite[],
    contractUnresolved: {},
  };
  let activeProjects = 0;
  let maxActiveProjects = 0;
  const diagnostics: BatchScanDiagnostic[] = [];
  const stageDirectory = mkdtempSync(join(tmpdir(), "repo-graph-batch-snapshot-"));
  const stagePath = join(stageDirectory, "rows.db");
  const stageDb = new Database(stagePath);
  stageDb.exec(`
    CREATE TABLE scan_nodes (id TEXT PRIMARY KEY, file_path TEXT NOT NULL, payload TEXT NOT NULL);
    CREATE TABLE scan_edges (edge_key TEXT PRIMARY KEY, payload TEXT NOT NULL);
    CREATE TABLE scan_lookups (payload TEXT NOT NULL);
    CREATE TABLE scan_bindings (payload TEXT NOT NULL);
    CREATE TABLE scan_calls (payload TEXT NOT NULL);
  `);
  let snapshot: GraphSnapshot;

  try {
  for (const [batchIndex, batch] of plan.batches.entries()) {
    const batchStarted = performance.now();
    let project: Project | undefined;
    let opened = false;
    try {
      project = new Project({
        compilerOptions: batch.compilerOptions,
        useInMemoryFileSystem: true,
        skipFileDependencyResolution: true,
        skipLoadingLibFiles: true,
      });
      for (const filePath of batch.filePaths) {
        project.createSourceFile(filePath, readFileSync(filePath, "utf8"));
      }
      opened = true;
      activeProjects++;
      maxActiveProjects = Math.max(maxActiveProjects, activeProjects);
      options.onProjectOpened?.(batch.tsConfigPath, activeProjects);
      const packageMap = new Map(batch.filePaths.map((filePath) => [
        filePath,
        plan.packageMap.get(filePath) ?? "root",
      ]));
      if (moduleResolverConfig !== batch.tsConfigPath) {
        moduleResolver = createModuleResolver(batch.compilerOptions, plannedFiles);
        moduleResolverConfig = batch.tsConfigPath;
      }
      const fragment = extractProjectGraph(
        project,
        packageMap,
        moduleResolver,
        (diagnostic) => emitStage(diagnostic, {
          tsConfigPath: batch.tsConfigPath,
          batchIndex: batchIndex + 1,
          batchCount: plan.batches.length,
        }),
        plan.projectRoot,
      );
      storeGraphRows(stageDb, fragment.nodes, fragment.edges);
      storeResolutionRows(stageDb, fragment);
      mergeFragment(combined, fragment, false, false);
      const diagnostic: BatchScanDiagnostic = {
        tsConfigPath: batch.tsConfigPath,
        fileCount: batch.filePaths.length,
        batchIndex: batchIndex + 1,
        batchCount: plan.batches.length,
        elapsedMs: Math.round(performance.now() - batchStarted),
        rssBytes: process.memoryUsage().rss,
      };
      diagnostics.push(diagnostic);
      options.onBatchCompleted?.(diagnostic);
    } catch (error) {
      throw new Error(
        `Could not scan TypeScript configuration ${batch.tsConfigPath}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    } finally {
      if (project) releaseProject(project);
      project = undefined;
      if (batchIndex + 1 < plan.batches.length
        && plan.batches[batchIndex + 1]?.tsConfigPath !== batch.tsConfigPath) {
        moduleResolver = undefined;
        moduleResolverConfig = undefined;
      }
      forceGarbageCollection();
      if (opened) {
        activeProjects--;
        options.onProjectReleased?.(batch.tsConfigPath, activeProjects);
      }
    }
  }

  readResolutionRows(stageDb, combined);
  snapshot = finalizeProjectGraph(
    combined,
    (diagnostic) => emitStage(diagnostic),
    (id) => !!stageDb.prepare("SELECT 1 AS found FROM scan_nodes WHERE id = ?").get(id),
  ) as GraphSnapshot;
  storeGraphRows(stageDb, snapshot.nodes, snapshot.edges);
  const graphRows = readGraphRows(stageDb);
  addPlaceholderNodes(graphRows.nodes, graphRows.edges);
  graphRows.nodes.sort(compareGraphNodes);
  snapshot.nodes = graphRows.nodes;
  snapshot.edges = graphRows.edges;
  } finally {
    stageDb.close();
    rmSync(stageDirectory, { recursive: true, force: true });
  }
  return {
    snapshot,
    filePaths: plan.filePaths,
    tsConfigPaths: plan.tsConfigPaths,
    maxActiveProjects,
    diagnostics,
    stageDiagnostics,
  };
}

/**
 * Scan an explicit set of source files with the scanner's bounded batch shape.
 *
 * @param filePaths Exact source closure to scan.
 * @param projectRoot Root used for source extraction.
 * @returns Snapshot, scanned paths, and sequential batch evidence.
 * @throws When a source file cannot be read or extracted.
 */
export function scanSourceFilesInBatches(
  filePaths: readonly string[],
  projectRoot: string,
  packageOwnership?: Map<string, string>,
): {
  snapshot: GraphSnapshot;
  filePaths: string[];
  batches: number;
  maxActiveProjects: number;
} {
  const plan = planProjectBatches(projectRoot);
  const plannedFiles = new Set(plan.filePaths);
  const selected = [...new Set(filePaths.map((path) => resolve(path)))].sort();
  const selectedSet = new Set(selected);
  const configByFile = new Map<string, ProjectBatch>();
  for (const batch of plan.batches) {
    for (const path of batch.filePaths) {
      if (selectedSet.has(path)) configByFile.set(path, batch);
    }
  }

  const groups = new Map<string, { compilerOptions: ts.CompilerOptions; files: string[] }>();
  for (const path of selected) {
    const config = configByFile.get(path);
    const key = config?.tsConfigPath ?? "";
    const group = groups.get(key);
    if (group) group.files.push(path);
    else groups.set(key, { compilerOptions: config?.compilerOptions ?? {}, files: [path] });
  }

  const combined: ProjectGraphFragment = {
    nodes: [],
    edges: [],
    symbolLookups: [],
    importBindings: [],
    deferredCalls: [],
    contractUnresolved: {},
  };
  for (const group of groups.values()) {
    const resolver = createModuleResolver(group.compilerOptions, plannedFiles);
    for (let offset = 0; offset < group.files.length; offset += MAX_SOURCE_FILES_PER_BATCH) {
      const paths = group.files.slice(offset, offset + MAX_SOURCE_FILES_PER_BATCH);
      const project = new Project({
        compilerOptions: group.compilerOptions,
        useInMemoryFileSystem: true,
        skipFileDependencyResolution: true,
        skipLoadingLibFiles: true,
      });
      try {
        for (const path of paths) project.createSourceFile(path, readFileSync(path, "utf8"));
        const packageMap = new Map(paths.map((path) => [
          path,
          packageOwnership?.get(path) ?? plan.packageMap.get(path) ?? "root",
        ]));
        mergeFragment(
          combined,
          extractProjectGraph(project, packageMap, resolver, undefined, projectRoot),
        );
      } finally {
        releaseProject(project);
        forceGarbageCollection();
      }
    }
  }

  const snapshot = finalizeProjectGraph(combined) as GraphSnapshot;
  return {
    snapshot,
    filePaths: selected,
    batches: [...groups.values()].reduce(
      (count, group) => count + Math.ceil(group.files.length / MAX_SOURCE_FILES_PER_BATCH),
      0,
    ),
    maxActiveProjects: 1,
  };
}
