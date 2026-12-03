/**
 * CLI Contract — Type definitions for the repo-graph command-line interface.
 *
 * These types are the source of truth for argument shapes, exit codes,
 * and output formats across all subcommands.
 */

// ── Subcommands ────────────────────────────────────────────────────────────

/** Supported repo-graph subcommands. */
export type Subcommand = "init" | "scan" | "update" | "query" | "search" | "deps" | "callers" | "path" | "stats" | "files" | "help" | "version" | "inspect" | "audit" | "config" | "explore" | "affected" | "impact" | "verify" | "install-hooks" | "benchmark" | "diff" | "export-dot" | "export-html";

// ── Per-subcommand argument shapes ─────────────────────────────────────────

/** Arguments for graph initialization. */
export interface InitArgs {
  dbPath: string;
}

/** Arguments for a full source scan. */
export interface ScanArgs {
  projectDir: string;
  dbPath: string;
  configPath?: string;
  includePatterns?: string[];
}

/** Arguments for a graph update. */
export interface UpdateArgs {
  dbPath: string;
  filePaths: string[];
  json?: boolean;
}

/** Arguments for hook installation. */
export interface InstallHooksArgs {
  path?: string;
  force?: boolean;
  json?: boolean;
}

/** Arguments for a raw SQL query. */
export interface QueryArgs {
  dbPath: string;
  sql: string;
  json?: boolean;
}

/** Arguments for dependency traversal. */
export interface DepsArgs {
  dbPath: string;
  name: string;
  downstream: boolean;
  json?: boolean;
  limit?: number;
  depth?: number;
  fromPackage?: string;
  toPackage?: string;
}

/** Arguments for caller traversal. */
export interface CallersArgs {
  dbPath: string;
  name: string;
  json?: boolean;
  limit?: number;
  depth?: number;
  fromPackage?: string;
  toPackage?: string;
}

/** Arguments for shortest-path lookup. */
export interface PathArgs {
  dbPath: string;
  from: string;
  to: string;
  json?: boolean;
}

/** Arguments for graph statistics. */
export interface StatsArgs {
  dbPath: string;
  json?: boolean;
}

/** Arguments for file listing. */
export interface FilesArgs {
  dbPath: string;
  pattern?: string;
  json?: boolean;
  limit?: number;
}

/** Arguments for node search. */
export interface SearchArgs {
  dbPath: string;
  keyword: string;
  json?: boolean;
  limit?: number;
  type?: string;
}

/** Arguments for help output. */
export interface HelpArgs {
  subcommand?: Subcommand;
}

/** Arguments for version output. */
export interface VersionArgs {}

/** Arguments for node inspection. */
export interface InspectArgs {
  dbPath: string;
  name: string;
  json?: boolean;
}

/** Arguments for graph and documentation audits. */
export interface AuditArgs {
  dbPath: string;
  json?: boolean;
  docs?: boolean;
  includeInternal?: boolean;
}

// ── Explore / Affected / Impact argument shapes ─────────────────────────────

/** Arguments for high-signal graph exploration. */
export interface ExploreArgs {
  dbPath: string;
  query: string;
  json?: boolean;
  limit?: number;
  depth?: number;
  includeSource?: boolean;
}

/** Arguments for affected-file traversal. */
export interface AffectedArgs {
  dbPath: string;
  files: string[];
  stdin?: boolean;
  json?: boolean;
  depth?: number;
  testsOnly?: boolean;
  filter?: string;
}

/** Arguments for blast-radius traversal. */
export interface ImpactArgs {
  dbPath: string;
  nodeOrFile: string;
  json?: boolean;
  depth?: number;
  edgeType?: string;
  includeSource?: boolean;
  fromPackage?: string;
  toPackage?: string;
}

/** Arguments for the verify verb. */
export interface VerifyCommandArgs {
  dbPath: string;
  symbol: string;
  newSig?: string;
  file?: string;
  changed?: string[];
  diff?: string;
  guardsPath?: string;
  json?: boolean;
  depth?: number;
}

/** Arguments for the benchmark verb. */
export interface BenchmarkCommandArgs {
  output?: string;
  updateBaseline: boolean;
  files?: number;
}

/** Arguments for git-based changed-file discovery. */
export interface DiffCommandArgs {
  dbPath: string;
  ref: string;
  committed: boolean;
  json: boolean;
  depth?: number;
  scope?: string;
  strict: boolean;
}

/** One selected export graph node with a project-relative file path. */
export interface ExportGraphNode {
  id: string;
  type: string;
  name: string;
  file_path: string;
  package_id: string | null;
}

/** One selected export graph edge as a distinct triple. */
export interface ExportGraphEdge {
  source: string;
  target: string;
  type: string;
}

/** Selected export graph with nodes sorted by id and edges sorted by triple. */
export interface ExportGraph {
  nodes: ExportGraphNode[];
  edges: ExportGraphEdge[];
}

/** Selection options for the shared export filter engine. */
export interface ExportSelectOptions {
  packages?: string[];
  nodeTypes?: string[];
  edgeTypes?: string[];
  from?: string;
  depth?: number;
}

/** Result of the shared export filter engine. */
export type ExportSelection =
  | { kind: "ok"; graph: ExportGraph; notes: string[] }
  | { kind: "none"; query: string }
  | { kind: "ambiguous"; query: string; candidates: SearchResult[] };

/** Arguments for the export-dot verb. */
export interface ExportDotCommandArgs {
  dbPath: string;
  output?: string;
  packages: string[];
  nodeTypes: string[];
  edgeTypes: string[];
  from?: string;
  depth?: number;
}

/** Arguments for the export-html verb. */
export interface ExportHtmlCommandArgs {
  dbPath: string;
  output?: string;
  packages: string[];
  nodeTypes: string[];
  edgeTypes: string[];
  from?: string;
  depth?: number;
  title?: string;
}

// ── Union of all possible parsed argument sets ─────────────────────────────

type ParsedArgsHints = Partial<Omit<InitArgs & ScanArgs & UpdateArgs & InstallHooksArgs & QueryArgs & DepsArgs & CallersArgs & PathArgs & StatsArgs & FilesArgs & SearchArgs & HelpArgs & InspectArgs & AuditArgs & ExploreArgs & AffectedArgs & ImpactArgs & VerifyCommandArgs & BenchmarkCommandArgs & DiffCommandArgs & ExportDotCommandArgs & ExportHtmlCommandArgs, "files">> & { files?: string[] | number };
type ParsedArgsFor<T> = T & ParsedArgsHints;

/** Discriminated union produced by CLI argument parsing. */
export type ParsedArgs =
  | { subcommand: "init"; args: ParsedArgsFor<InitArgs> }
  | { subcommand: "scan"; args: ParsedArgsFor<ScanArgs> }
  | { subcommand: "update"; args: ParsedArgsFor<UpdateArgs> }
  | { subcommand: "query"; args: ParsedArgsFor<QueryArgs> }
  | { subcommand: "search"; args: ParsedArgsFor<SearchArgs> }
  | { subcommand: "deps"; args: ParsedArgsFor<DepsArgs> }
  | { subcommand: "callers"; args: ParsedArgsFor<CallersArgs> }
  | { subcommand: "path"; args: ParsedArgsFor<PathArgs> }
  | { subcommand: "stats"; args: ParsedArgsFor<StatsArgs> }
  | { subcommand: "files"; args: ParsedArgsFor<FilesArgs> }
  | { subcommand: "help"; args: ParsedArgsFor<HelpArgs> }
  | { subcommand: "version"; args: ParsedArgsFor<VersionArgs> }
  | { subcommand: "inspect"; args: ParsedArgsFor<InspectArgs> }
  | { subcommand: "audit"; args: ParsedArgsFor<AuditArgs> }
  | { subcommand: "explore"; args: ParsedArgsFor<ExploreArgs> }
  | { subcommand: "affected"; args: ParsedArgsFor<AffectedArgs> }
  | { subcommand: "impact"; args: ParsedArgsFor<ImpactArgs> }
  | { subcommand: "verify"; args: ParsedArgsFor<VerifyCommandArgs> }
  | { subcommand: "benchmark"; args: ParsedArgsFor<BenchmarkCommandArgs> }
  | { subcommand: "diff"; args: ParsedArgsFor<DiffCommandArgs> }
  | { subcommand: "export-dot"; args: ParsedArgsFor<ExportDotCommandArgs> }
  | { subcommand: "export-html"; args: ParsedArgsFor<ExportHtmlCommandArgs> }
  | { subcommand: "install-hooks"; args: ParsedArgsFor<InstallHooksArgs> }
  | { subcommand: "config"; args: ParsedArgsFor<{}> };

// ── Exit codes ─────────────────────────────────────────────────────────────

export const ExitCode = {
  Success: 0,
  NotFound: 1,
  Ambiguous: 2,
  Misuse: 3,
  RuntimeError: 4,
} as const;

/** Numeric process exit-code value. */
export type ExitCodeValue = (typeof ExitCode)[keyof typeof ExitCode];

// ── Progress output (stderr) ───────────────────────────────────────────────

/** Progress payload for a source scan. */
export interface ScanProgress {
  filesScanned: number;
  nodesExtracted: number;
  edgesExtracted: number;
  elapsedMs: number;
}

/** Progress payload for an update. */
export interface UpdateProgress {
  filesUpdated: number;
  nodesDeleted: number;
  nodesInserted: number;
  edgesDeleted: number;
  edgesInserted: number;
}

// ── Phase 1 remediation contracts ──────────────────────────────────────────

/** Stable lifecycle stages emitted by an incremental reconciliation. */
export type UpdateStageName =
  | "input_normalization"
  | "metadata_validation"
  | "closure_discovery"
  | "bounded_project_creation"
  | "bounded_scan"
  | "relationship_reconciliation"
  | "persistence"
  | "fts_sync"
  | "complete"
  | "fallback";

/** Lifecycle outcome for one update diagnostic event. */
export type UpdateDiagnosticStatus = "started" | "completed" | "fallback" | "failed";

/**
 * Progress event for an update.
 *
 * Diagnostics are a side channel: they are written to stderr and must never
 * be included in the machine-readable JSON emitted on stdout.
 */
export interface UpdateDiagnosticEvent {
  stage: UpdateStageName;
  status: UpdateDiagnosticStatus;
  channel: "stderr";
  elapsedMs?: number;
  rssBytes?: number;
  filesScanned?: number;
  affectedFileCount?: number;
  message?: string;
}

/** Observer signature for update diagnostics. */
export type UpdateDiagnosticObserver = (event: UpdateDiagnosticEvent) => void;

/** Whether an update reconciles a bounded closure or the complete project. */
export type UpdateMode = "incremental" | "full-rescan";

/** Source change kind after input paths have been normalized. */
export type ChangedFileKind = "added" | "edited" | "deleted" | "renamed";

/** One normalized changed-file record. */
export interface NormalizedChangedFile {
  path: string;
  kind: ChangedFileKind;
  /** Previous path is required for the old side of a rename. */
  previousPath?: string;
}

/** Canonical changed-file set consumed by closure discovery. */
export interface NormalizedChangeSet {
  files: NormalizedChangedFile[];
}

/** Why a file belongs to the bounded reconciliation closure. */
export type ReconciliationFileRole =
  | "changed"
  | "reverse-importer"
  | "relationship-owner"
  | "package-owner";

/** One file included in the reconciliation closure and its provenance. */
export interface ReconciliationFileEntry {
  path: string;
  roles: ReconciliationFileRole[];
  /** Persisted node or file IDs that caused this file to enter the closure. */
  causes?: string[];
}

/** Explicit safety limits for changed-file and dependency-closure discovery. */
export interface ReconciliationClosureBudget {
  /** Maximum number of files that may be scanned or reconciled. */
  maxFiles: number;
  /** Maximum reverse-dependency depth walked from a changed file. */
  maxDepth: number;
  /** Maximum cross-boundary relationship owners admitted to the closure. */
  maxRelationshipOwners: number;
}

/** Deterministic default safety budget for normal explicit-file updates. */
export const DEFAULT_RECONCILIATION_CLOSURE_BUDGET = {
  maxFiles: 512,
  maxDepth: 3,
  maxRelationshipOwners: 256,
} as const satisfies ReconciliationClosureBudget;

/** Changed files plus reverse importers and relationship owners to reconcile. */
export interface ReconciliationClosure {
  changedFiles: NormalizedChangedFile[];
  affectedFiles: ReconciliationFileEntry[];
  budget: ReconciliationClosureBudget;
  withinBudget: boolean;
}

/** Stable reasons that permit an explicit update to fall back to a full scan. */
export type UpdateFallbackReason =
  | "empty-input"
  | "missing-required-metadata"
  | "incompatible-schema"
  | "affected-closure-too-large"
  | "unsafe-resolution";

/** Full-scan fallback receipt included in the additive update result contract. */
export interface UpdateFallback {
  reason: UpdateFallbackReason;
  /** Human-readable context is diagnostic and is not used for comparisons. */
  message?: string;
}

/** Mutation counters covering every persisted reconciliation surface. */
export interface ReconciliationMutationCounts {
  nodesDeleted: number;
  nodesInserted: number;
  edgesDeleted: number;
  edgesInserted: number;
  filesUpdated: number;
  filesDeleted: number;
  ftsRowsUpdated: number;
  documentationRowsUpdated: number;
  placeholdersReconciled: number;
  packageOwnershipUpdated: number;
}

/**
 * Atomicity contract for partial reconciliation.
 *
 * Implementations must publish nodes, edges, freshness rows, FTS rows,
 * documentation, placeholders, package ownership, and graph metadata as one
 * transaction. A failure must leave all untouched rows and the previous graph
 * state intact.
 */
export interface AtomicReconciliationContract {
  transactionallyPublished: true;
  rollbackOnFailure: true;
  preservesUnchangedRows: true;
  mutationCounts: ReconciliationMutationCounts;
}

/**
 * Complete additive result contract for incremental or fallback updates.
 *
 * `fallback` is absent for a normal bounded reconciliation and present when
 * `mode` is `"full-rescan"` because one of the stable fallback conditions was
 * encountered.
 */
export interface UpdateResultContract {
  mode: UpdateMode;
  conflict: boolean;
  fallbackToFullScan: boolean;
  fallback?: UpdateFallback;
  filesScanned: number;
  affectedFileCount: number;
  mutations: ReconciliationMutationCounts;
  atomicity: AtomicReconciliationContract;
}

// ── Scanner output contract ────────────────────────────────────────────────

/**
 * Node ID format: `<type>:<file_path>:<name>`
 * For file nodes, the name is omitted: `file:<file_path>`
 */
export type NodeId = string;

/** A normalized JSDoc tag stored with a graph node. */
export interface DocumentationTag {
  name: string;
  text: string;
  subject?: string;
}

/** A structured parameter description extracted from a JSDoc block. */
export interface DocumentationParam {
  name: string;
  description: string;
}

/** Versioned documentation payload persisted with supported public nodes. */
export interface NodeDocumentation {
  version: 1;
  hasJsDoc: boolean;
  description: string;
  params: DocumentationParam[];
  returns?: string;
  tags: DocumentationTag[];
  declarationForm?: string;
}

/** Persisted graph node contract. */
export interface GraphNode {
  id: NodeId;
  type: NodeType;
  name: string;
  filePath: string;
  lineStart?: number;
  lineEnd?: number;
  summary?: string;
  documentation?: NodeDocumentation;
  tags?: string[];
  complexity?: "simple" | "moderate" | "complex";
  languageNotes?: string;
  layerId?: string;
  packageId?: string;
}

/** Persisted node categories. */
export type NodeType =
  | "file"
  | "function"
  | "class"
  | "interface"
  | "type_alias"
  | "variable"
  | "import"
  | "export"
  | "schema"
  | "field"
  | "route"
  | "param"
  | "contract";

/** Scanner-derived node kinds with a shared standalone-audit extractor. */
export type DerivedNodeType = "field" | "route";

/** Lifecycle state of a persisted scanner-derived identity. */
export type DerivedNodeAuditState = "current" | "stale" | "unsupported";

/** Stable identity for a supported field or route node. */
export interface DerivedNodeIdentity {
  id: NodeId;
  type: DerivedNodeType;
  name: string;
  filePath: string;
  /** Source positions are diagnostics; identity comparisons use `id`. */
  lineStart?: number;
  lineEnd?: number;
}

/** A source form that the extractor deliberately cannot identify yet. */
export interface UnsupportedDerivedNode {
  filePath: string;
  type?: DerivedNodeType;
  name?: string;
  declarationForm?: string;
  reason: string;
}

/**
 * Shared per-file extraction result consumed by both scanning and auditing.
 * Supported identities are compared with persisted IDs; unsupported entries
 * remain informational `unauditedSymbols` disclosures.
 */
export interface DerivedNodeExtraction {
  filePath: string;
  identities: DerivedNodeIdentity[];
  unsupported: UnsupportedDerivedNode[];
}

/** Pure extractor shape shared by full scans and standalone audits. */
export type DerivedNodeExtractor = (
  sourceText: string,
  filePath: string,
) => DerivedNodeExtraction;

/** One persisted derived identity and its audit classification. */
export interface DerivedNodeAuditEntry extends DerivedNodeIdentity {
  state: DerivedNodeAuditState;
  reason?: string;
}

/** Summary used to keep current, stale, and unsupported states distinct. */
export interface DerivedNodeAuditSummary {
  current: DerivedNodeIdentity[];
  stale: DerivedNodeIdentity[];
  unsupported: UnsupportedDerivedNode[];
}

/** Persisted graph edge contract. */
export interface GraphEdge {
  source: NodeId;
  target: NodeId;
  type: EdgeType | string;
  direction: "forward" | "backward" | "bidirectional";
  weight?: number;
  /** JSON-encoded metadata; import edges use `ImportResolutionMetadata`. */
  metadata?: string;
}

/** Built-in graph edge categories. */
export type EdgeType =
  | "contains"
  | "imports"
  | "extends"
  | "implements"
  | "calls"
  | "depends_on"
  | "exports"
  | "tested_by"
  | "has_field"
  | "references"
  | "renders"
  | "uses_hook"
  | "queries"
  | "mutates"
  | "param_flow"
  | "provides"
  | "consumes";

/**
 * Edge types the scanner produces.
 *
 * A configured custom edge must use another type. The bounded reconciliation
 * replaces the stored rows of a configured type, so a shared type would remove
 * the rows of the scanner.
 */
export const SCANNER_EDGE_TYPES: readonly EdgeType[] = [
  "contains",
  "imports",
  "extends",
  "implements",
  "calls",
  "depends_on",
  "exports",
  "tested_by",
  "has_field",
  "references",
  "renders",
  "uses_hook",
  "queries",
  "mutates",
  "param_flow",
  "provides",
  "consumes",
];

// ── Import resolution contract ─────────────────────────────────────────────

/** Classification persisted on every import edge. */
export type ImportResolution =
  | "resolved-internal"
  | "intentionally-excluded"
  | "external"
  | "unresolved";

/** Why an import is intentionally excluded or remains unresolved. */
export type ImportResolutionReason =
  | "generated"
  | "declaration-only"
  | "non-typescript"
  | "excluded-by-config"
  | "external-package"
  | "missing-internal-target"
  | "unresolved-module";

/** Whether a missing import endpoint is an actionable structural finding. */
export type ImportActionability = "actionable" | "non-actionable";

/**
 * JSON metadata persisted with an import edge.
 *
 * A missing internal target is `unresolved` and `actionable`; generated,
 * declaration-only, CSS, and other intentionally excluded targets are
 * explicitly non-actionable. Consumers must use this metadata rather than
 * path-name heuristics when deciding whether an orphan edge is a failure.
 */
export interface ImportResolutionMetadata {
  resolution: ImportResolution;
  actionability: ImportActionability;
  specifier?: string;
  targetPath?: string;
  reason?: ImportResolutionReason;
}

// ── Config types ──────────────────────────────────────────────────────────

/** Configuration for one custom graph edge type. */
export interface CustomEdgeDef {
  type: string;
  description?: string;
  sourceType: NodeType;
  targetType: NodeType;
  pattern: {
    sourceImport?: string;
    targetName?: string;
  };
  scope?: "same-file" | "imported" | "all";
}

/** Contract-layer configuration consumed by the audit. */
export interface ContractConfig {
  /** Contract ids that are never reported as dead-route orphans. */
  allow?: string[];
}

/** Project configuration consumed by the scanner. */
export interface BuildGraphConfig {
  customEdges?: CustomEdgeDef[];
  contracts?: ContractConfig;
}

// ── Query/Search output contract ───────────────────────────────────────────

/** A rendered table column descriptor. */
export interface TableColumn {
  name: string;
  width: number;
}

/** Normalized raw-query output. */
export interface QueryResult {
  columns: string[];
  rows: (string | number | null)[][];
}

/** Search result for one persisted graph node. */
export interface SearchResult {
  id: string;
  type: NodeType;
  name: string;
  filePath: string;
  summary?: string;
  documentation?: NodeDocumentation;
}

// ── Explore / Affected / Impact output types ────────────────────────────────

/** Freshness status for a single file relative to its indexed_at timestamp. */
export interface FileFreshnessEntry {
  path: string;
  status: "current" | "stale" | "missing";
  indexedAt?: number;
  modifiedAt?: number;
}

/** Freshness block attached to explore/impact JSON output. */
export interface FreshnessBlock {
  stale: string[];
  missing: string[];
  checkedAt: number;
}

/** A direct relationship surfaced by explore or impact. */
export interface RelationshipEntry {
  sourceId: string;
  targetId: string;
  edgeType: EdgeType | string;
  direction: "forward" | "backward";
  targetName: string;
  targetFilePath: string;
  targetType: NodeType;
  /** Number of persisted edges from the resolved root to this relationship. */
  depth?: number;
  /** Persisted node IDs visited from the resolved root, in traversal order. */
  path?: string[];
}

/** A bounded source-code excerpt with stable line numbers. */
export interface SourceSnippet {
  nodeId: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  content: string;
  truncated: boolean;
}

/** Group name for affected-file output classification. */
export type AffectedGroup = "tests" | "routes" | "components" | "dataAccess" | "other";

/** A single affected file with its classification group and provenance paths. */
export interface AffectedFileEntry {
  path: string;
  group: AffectedGroup;
  paths: string[][];
}

/** Top-level JSON output for `repo-graph explore`. */
export interface ExploreOutput {
  query: string;
  matches: SearchResult[];
  relationships: RelationshipEntry[];
  sourceSnippets: SourceSnippet[];
  freshness: FreshnessBlock;
  truncated: boolean;
  nextQuery?: string;
}

/** Top-level JSON output for `repo-graph affected`. */
export interface AffectedOutput {
  changedFiles: string[];
  affected: AffectedFileEntry[];
  truncated: boolean;
  testsOnly: boolean;
}

/** Top-level JSON output for `repo-graph impact`. */
export interface ImpactOutput {
  root: string;
  /** Combined incoming + outgoing relationships (alias for upstream + downstream). */
  relationships: RelationshipEntry[];
  /** Edges that point AT the root (what depends on the root). */
  upstream: RelationshipEntry[];
  /** Edges that point AWAY FROM the root (what the root depends on). */
  downstream: RelationshipEntry[];
  routes: string[];
  components: string[];
  hooks: string[];
  schemas: string[];
  fields: string[];
  paramFlow: Array<{ source: string; target: string; tainted: boolean }>;
  affectedTests: string[];
  freshness: FreshnessBlock;
  truncated: boolean;
  sourceSnippets?: SourceSnippet[];
  nextQuery?: string;
}

/** Signature-change class reported by `repo-graph verify`. */
export type VerifyChange = "additive" | "breaking" | "none";

/** One caller of a verified symbol. */
export interface VerifyCaller {
  file: string;
  symbol: string;
  depth: number;
}

/** Result of one guard rule. */
export interface VerifyGuardResult {
  id: string;
  kind: "co-change" | "boundary";
  pass: boolean;
}

/** Top-level JSON output for `repo-graph verify`. */
export interface VerifyOutput {
  symbol: string;
  file: string;
  change: VerifyChange;
  callers: VerifyCaller[];
  /** Direct callers and implementors (depth 1) outside the changed set. The verdict uses this list. */
  uncovered: VerifyCaller[];
  /** Callers at depth 2 and deeper outside the changed set. Possible impact. The verdict ignores this list. */
  uncoveredTransitive: VerifyCaller[];
  guards: VerifyGuardResult[];
  /** `pass` or `fail` is a proven verdict. `unknown` means no verdict could be established. */
  verdict: "pass" | "fail" | "unknown";
  /** Present only with an `unknown` verdict: why coverage cannot be proven. */
  message?: string;
  freshness: FreshnessBlock;
}

/** Category reported by the documentation audit. */
export type DocumentationIssueCategory =
  | "missing_jsdoc"
  | "missing_description"
  | "missing_param"
  | "mismatched_param"
  | "missing_returns"
  | "duplicate_tag"
  | "extra_tag"
  | "unsupported_form";

/** One documentation contract violation for a persisted public node. */
export interface DocumentationIssue {
  id: string;
  type: NodeType;
  name: string;
  filePath: string;
  category: DocumentationIssueCategory;
  message: string;
}

// ── Ranking and output budgets ──────────────────────────────────────────────

/**
 * Match scoring order for explore search results.
 * Lower index = higher priority. Implementation must break ties using the
 * next criterion in the list.
 */
export const MATCH_SCORING_ORDER = [
  "exact_node_name",
  "file_path",
  "fts_rank",
  "tags",
  "relationship_proximity",
] as const;

/** Default limits for explore/affected/impact output. */
export const OutputLimits = {
  /** Maximum number of search matches returned. */
  matches: 20,
  /** Maximum number of relationship entries per match or traversal hop. */
  relationshipFanout: 50,
  /** Maximum traversal depth for affected/impact edge walks. */
  traversalDepth: 3,
  /** Maximum lines in a source snippet excerpt. */
  sourceSnippetLines: 10,
} as const;

/**
 * Metadata appended to output when truncation occurs.
 * Implementation must include this in JSON output and suggest next-query
 * guidance in text output.
 */
export interface TruncationMeta {
  truncated: boolean;
  totalAvailable: number;
  returned: number;
  nextQuery?: string;
}

// ── Graph metadata contract ─────────────────────────────────────────────────

/**
 * Structured metadata stored in the `meta` table under the key `"graph"`.
 * Tracks schema version for conflict detection and the last commit SHA
 * that updated the graph.
 */
export interface GraphMetadata {
  schemaVersion: string;
  commitSha: string | null;
  lastIndexedAt?: number;
}

// ── Affected/impact traversal semantics ─────────────────────────────────────

/**
 * Edge types counted for reverse impact traversal.
 * Only these edge types are walked when computing the blast radius of a
 * changed file or symbol.
 */
export const IMPACT_TRAVERSAL_EDGE_TYPES: readonly EdgeType[] = [
  "imports",
  "calls",
  "references",
  "renders",
  "queries",
  "mutates",
  "param_flow",
  "uses_hook",
  "tested_by",
] as const;

/**
 * Default glob patterns for test-file classification.
 * Files matching any of these patterns are placed in the `tests` group.
 */
export const TEST_FILE_PATTERNS: readonly string[] = [
  "*.test.ts",
  "*.test.tsx",
  "*.spec.ts",
  "*.spec.tsx",
  "__tests__/**",
  "e2e/**",
  "playwright/**",
] as const;

/**
 * Output group names for affected-file classification.
 * The order defines display priority in text output.
 */
export const AFFECTED_GROUP_NAMES: readonly AffectedGroup[] = [
  "tests",
  "routes",
  "components",
  "dataAccess",
  "other",
] as const;

// ── Continuous-improvement checkpoint contract ─────────────────────────────

/** Allowed reporting scope for a build-graph workflow checkpoint. */
export type ContinuousImprovementScope = "repo-graph" | "build-graph-skill";

/** Required outcome vocabulary for the end-of-workflow checkpoint. */
export type ContinuousImprovementOutcomeKind =
  | "submitted"
  | "submission-failed"
  | "no-report-warranted";

/** Receipt proving both open and closed issue searches were performed. */
export interface DuplicateIssueSearchReceipt {
  query: string;
  searchedOpenIssues: true;
  searchedClosedIssues: true;
  matches: string[];
}

/**
 * Checksum receipt for the tracked and installed build-graph skill copies.
 * Release verification must set `matches` only after comparing both hashes.
 */
export interface SkillChecksumReceipt {
  trackedPath: string;
  installedPath: string;
  trackedSha256: string;
  installedSha256: string;
  matches: boolean;
}

/** Successful, auditable issue submission outcome. */
export interface ImprovementSubmitted {
  outcome: "submitted";
  scope: ContinuousImprovementScope;
  duplicateSearch: DuplicateIssueSearchReceipt;
  issueUrl: string;
}

/** Failed issue submission outcome retaining the actual error. */
export interface ImprovementSubmissionFailed {
  outcome: "submission-failed";
  scope: ContinuousImprovementScope;
  duplicateSearch: DuplicateIssueSearchReceipt;
  error: string;
}

/** Explicit outcome when no in-scope report is warranted. */
export interface ImprovementNoReportWarranted {
  outcome: "no-report-warranted";
  scope: ContinuousImprovementScope;
  duplicateSearch: DuplicateIssueSearchReceipt;
  reason: string;
}

/** Discriminated result of the continuous-improvement checkpoint. */
export type ContinuousImprovementOutcome =
  | ImprovementSubmitted
  | ImprovementSubmissionFailed
  | ImprovementNoReportWarranted;

/** Checkpoint receipt, including optional release-only skill verification. */
export interface ContinuousImprovementCheckpoint {
  outcome: ContinuousImprovementOutcome;
  skillChecksum?: SkillChecksumReceipt;
}

// ── Normalized graph comparison contract ───────────────────────────────────

/** Persisted surfaces that must participate in scan/update equivalence. */
export type NormalizedGraphArtifact =
  | "nodes"
  | "edges"
  | "nodes_fts"
  | "files"
  | "documentation"
  | "metadata";

/** Rules for comparing an incremental graph with a clean full scan. */
export interface NormalizedGraphComparisonContract {
  artifacts: readonly NormalizedGraphArtifact[];
  /** SQLite rowids and other physical index identifiers are excluded. */
  ignoredPhysicalMetadata: readonly string[];
  /** Timestamp/commit fields are compared only when supplied as test inputs. */
  normalizedVolatileMetadata: readonly string[];
  /** Edge metadata is parsed and canonicalized before comparison. */
  canonicalizeJsonMetadata: true;
}
