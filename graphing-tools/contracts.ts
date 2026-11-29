/**
 * Contract layer — static HTTP route and environment-variable dependency
 * matching.
 *
 * The layer extracts two contract families from a scanned project:
 *
 * - HTTP contracts: `http:<METHOD> <normalized path>` ids. Route handlers
 *   (Next.js `route.ts` files and Hono-style `app.get(...)` calls) provide
 *   them; `fetch(...)` call sites consume them. Path parameters in `[id]`,
 *   `:id`, and `${id}` form all normalize to `{}`.
 * - Env contracts: `env:<NAME>` ids. Plain-text env writes (`.env`,
 *   `.env.example`, `.env.local`, `turbo.json` `env`/`globalEnv`,
 *   docker-compose `environment` sections, and `next.config` `env` keys)
 *   provide them; `process.env.NAME` reads consume them.
 *
 * Only env variable names and source locations are stored. Env values,
 * credentials, and URL query strings are never read into the graph.
 *
 * Contract nodes and their `provides`/`consumes` edges are not part of
 * `IMPACT_TRAVERSAL_EDGE_TYPES`, so reach and impact output do not change.
 */

import { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "fs";
import { basename, join, resolve } from "path";
import { SyntaxKind, type CallExpression, type Node as TsMorphNode, type SourceFile, type TemplateExpression } from "ts-morph";
import type { GraphEdge, GraphNode } from "./contract";
import { extractDerivedGraphFromSourceFile } from "./derived-extraction";
import { getMeta } from "./meta";

/** Meta-table key holding the per-file unresolved fetch-target counts. */
export const CONTRACT_UNRESOLVED_META_KEY = "contract_unresolved";

/** HTTP methods recognized as API route handlers. */
const HTTP_METHODS = new Set(["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]);

/** Env variable name shape accepted for contracts. */
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Edge metadata persisted on every contract edge. */
export interface ContractEdgeMetadata {
  file: string;
  line: number;
}

/** Nodes, edges, and unresolved counts produced by contract extraction. */
export interface ContractExtraction {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Unresolved dynamic fetch-target count per absolute source-file path. */
  unresolvedByFile: Record<string, number>;
}

/** Orphan kinds reported by the contract audit rule. */
export type ContractOrphanKind = "dead-route" | "unserved-fetch" | "unread-env" | "unset-env";

/** One contract orphan with its source location. */
export interface ContractOrphan {
  kind: ContractOrphanKind;
  contractId: string;
  file: string;
  line: number;
}

/** Contract section added to the audit report. */
export interface ContractOrphansReport {
  /** Contracts with at least one provider and one consumer. */
  matched: number;
  /** Dynamic fetch targets that could not be normalized. */
  unresolved: number;
  deadRoutes: ContractOrphan[];
  unservedFetches: ContractOrphan[];
  unreadEnvs: ContractOrphan[];
  unsetEnvs: ContractOrphan[];
}

/**
 * Normalize a route or fetch path to its canonical contract form.
 *
 * `[id]`, `[...slug]`, `:id`, and `${id}` segments all become `{}`.
 *
 * @param path Raw route or fetch path.
 * @returns Canonical path with every dynamic segment replaced by `{}`.
 */
export function normalizeContractPath(path: string): string {
  return path
    .replace(/\$\{[^}]*\}/g, "{}")
    .replace(/\[(?:\.\.\.)?[^\]]+\]/g, "{}")
    .replace(/:[^/{}]+/g, "{}");
}

/**
 * Build the canonical contract id for an HTTP method and path.
 *
 * @param method Uppercase HTTP method.
 * @param path Route or fetch path; normalized before use.
 * @returns Canonical `http:<METHOD> <path>` contract id.
 */
export function httpContractId(method: string, path: string): string {
  return `http:${method.toUpperCase()} ${normalizeContractPath(path)}`;
}

/**
 * Build the canonical contract id for an env variable name.
 *
 * @param name Env variable name.
 * @returns Canonical `env:<NAME>` contract id.
 */
export function envContractId(name: string): string {
  return `env:${name}`;
}

interface ContractGraphBuilder {
  nodes: Map<string, GraphNode>;
  edges: Map<string, GraphEdge>;
}

function createBuilder(): ContractGraphBuilder {
  return { nodes: new Map(), edges: new Map() };
}

function addContractNode(builder: ContractGraphBuilder, contractId: string): void {
  if (!builder.nodes.has(contractId)) {
    builder.nodes.set(contractId, { id: contractId, type: "contract", name: contractId, filePath: "" });
  }
}

function addContractEdge(
  builder: ContractGraphBuilder,
  source: string,
  contractId: string,
  type: "provides" | "consumes",
  file: string,
  line: number,
): void {
  addContractNode(builder, contractId);
  const metadata = JSON.stringify({ file, line } satisfies ContractEdgeMetadata);
  const key = `${source} ${contractId} ${type} ${metadata}`;
  if (!builder.edges.has(key)) {
    builder.edges.set(key, { source, target: contractId, type, direction: "forward", weight: 1.0, metadata });
  }
}

function stripQueryAndFragment(raw: string): string {
  const cut = raw.search(/[?#]/);
  return cut >= 0 ? raw.slice(0, cut) : raw;
}

/**
 * Reduce a fetch URL literal to a matchable path.
 *
 * Query strings and fragments are removed. Absolute `http(s)` URLs lose
 * their scheme and authority, which also drops any credential-bearing
 * userinfo; only the pathname survives. Returns `undefined` when no path
 * can be recovered.
 */
function fetchPathFromLiteral(raw: string): string | undefined {
  let text = stripQueryAndFragment(raw.trim());
  if (/^https?:\/\//i.test(text)) {
    try {
      text = new URL(text).pathname;
    } catch {
      return undefined;
    }
  }
  if (text === "") return undefined;
  return text;
}

/**
 * Rebuild a fetch path from a template literal.
 *
 * Each `${...}` span becomes `{}`. A template whose first span is dynamic
 * (an empty head) has an unknown base and cannot be normalized.
 */
function fetchPathFromTemplate(template: TemplateExpression): string | undefined {
  const head = template.getHead().getLiteralText();
  if (head === "") return undefined;
  let path = head;
  for (const span of template.getTemplateSpans()) {
    path += "{}" + span.getLiteral().getLiteralText();
  }
  return path;
}

function fetchMethod(call: CallExpression): string {
  const options = call.getArguments()[1];
  if (options?.getKind() !== SyntaxKind.ObjectLiteralExpression) return "GET";
  for (const property of options.asKind(SyntaxKind.ObjectLiteralExpression)!.getProperties()) {
    if (property.getKind() !== SyntaxKind.PropertyAssignment) continue;
    const assignment = property.asKind(SyntaxKind.PropertyAssignment)!;
    if (assignment.getName() !== "method") continue;
    const initializer = assignment.getInitializer();
    if (initializer?.getKind() === SyntaxKind.StringLiteral) {
      return initializer.asKind(SyntaxKind.StringLiteral)!.getLiteralValue().toUpperCase();
    }
  }
  return "GET";
}

function isPageRouteFile(filePath: string): boolean {
  return /[\\/]page\.tsx?$/.test(filePath);
}

/**
 * Extract HTTP and env-read contracts from TypeScript source files.
 *
 * Route handlers provide HTTP contracts; `fetch` call sites and
 * `process.env.NAME` reads consume them. Fetch targets that are not
 * static literals or statically anchored templates are counted as
 * unresolved per file and produce no node, edge, or orphan.
 *
 * @param sourceFiles Source files to inspect.
 * @param resolveOwner Resolves the graph node id that owns an AST node
 *   (the enclosing function node, or the file node at top level).
 * @returns Contract nodes, edges, and per-file unresolved counts.
 */
export function extractCodeContracts(
  sourceFiles: readonly SourceFile[],
  resolveOwner: (node: TsMorphNode) => string,
): ContractExtraction {
  const builder = createBuilder();
  const unresolvedByFile: Record<string, number> = {};

  for (const sourceFile of sourceFiles) {
    const filePath = sourceFile.getFilePath();

    // Route providers from the shared derived extraction (cached per file).
    for (const route of extractDerivedGraphFromSourceFile(sourceFile).routes) {
      const identity = route.identity;
      // Page routes serve browser navigation, not fetch call sites.
      if (isPageRouteFile(identity.filePath)) continue;
      const separator = identity.name.indexOf(" ");
      if (separator <= 0) continue;
      const method = identity.name.slice(0, separator);
      const routePath = identity.name.slice(separator + 1);
      if (!HTTP_METHODS.has(method) || !routePath.startsWith("/")) continue;
      addContractEdge(
        builder,
        identity.id,
        httpContractId(method, routePath),
        "provides",
        filePath,
        identity.lineStart ?? 1,
      );
    }

    // Fetch consumers.
    for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
      if (call.getExpression().getText() !== "fetch") continue;
      const argument = call.getArguments()[0];
      if (!argument) continue;
      let rawPath: string | undefined;
      if (argument.getKind() === SyntaxKind.StringLiteral) {
        rawPath = fetchPathFromLiteral(argument.asKind(SyntaxKind.StringLiteral)!.getLiteralValue());
      } else if (argument.getKind() === SyntaxKind.NoSubstitutionTemplateLiteral) {
        rawPath = fetchPathFromLiteral(argument.asKind(SyntaxKind.NoSubstitutionTemplateLiteral)!.getLiteralValue());
      } else if (argument.getKind() === SyntaxKind.TemplateExpression) {
        rawPath = fetchPathFromTemplate(argument.asKind(SyntaxKind.TemplateExpression)!);
        if (rawPath !== undefined) rawPath = fetchPathFromLiteral(rawPath);
      }
      if (rawPath === undefined) {
        unresolvedByFile[filePath] = (unresolvedByFile[filePath] ?? 0) + 1;
        continue;
      }
      addContractEdge(
        builder,
        resolveOwner(call),
        httpContractId(fetchMethod(call), rawPath),
        "consumes",
        filePath,
        call.getStartLineNumber(),
      );
    }

    // Env-read consumers.
    for (const access of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAccessExpression)) {
      if (access.getExpression().getText() !== "process.env") continue;
      const name = access.getName();
      if (!ENV_NAME_PATTERN.test(name)) continue;
      addContractEdge(
        builder,
        resolveOwner(access),
        envContractId(name),
        "consumes",
        filePath,
        access.getStartLineNumber(),
      );
    }
  }

  return { nodes: [...builder.nodes.values()], edges: [...builder.edges.values()], unresolvedByFile };
}

function addEnvFileNode(builder: ContractGraphBuilder, filePath: string, lineEnd: number): string {
  const fileId = `file:${filePath}`;
  if (!builder.nodes.has(fileId)) {
    builder.nodes.set(fileId, { id: fileId, type: "file", name: basename(filePath), filePath, lineStart: 1, lineEnd });
  }
  return fileId;
}

function readTextFile(filePath: string): string | undefined {
  try {
    if (!existsSync(filePath)) return undefined;
    return readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
}

function collectDotEnv(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  const lines = text.split("\n");
  const fileId = addEnvFileNode(builder, filePath, lines.length);
  lines.forEach((line, index) => {
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(line);
    if (!match) return;
    addContractEdge(builder, fileId, envContractId(match[1]), "provides", filePath, index + 1);
  });
}

function findNameLine(lines: readonly string[], name: string): number {
  const needle = `"${name}"`;
  const index = lines.findIndex((line) => line.includes(needle));
  return index >= 0 ? index + 1 : 1;
}

function collectTurboJson(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return;
  }
  if (typeof parsed !== "object" || parsed === null) return;
  const lines = text.split("\n");
  const fileId = addEnvFileNode(builder, filePath, lines.length);
  const record = parsed as { globalEnv?: unknown; env?: unknown };
  for (const list of [record.globalEnv, record.env]) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry !== "string" || !ENV_NAME_PATTERN.test(entry)) continue;
      addContractEdge(builder, fileId, envContractId(entry), "provides", filePath, findNameLine(lines, entry));
    }
  }
}

function collectDockerCompose(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  const lines = text.split("\n");
  const fileId = addEnvFileNode(builder, filePath, lines.length);
  let environmentIndent = -1;
  lines.forEach((line, index) => {
    const blockStart = /^(\s*)environment:\s*$/.exec(line);
    if (blockStart) {
      environmentIndent = blockStart[1].length;
      return;
    }
    if (environmentIndent < 0 || line.trim() === "") return;
    const indent = /^\s*/.exec(line)![0].length;
    if (indent <= environmentIndent) {
      environmentIndent = -1;
      return;
    }
    const listEntry = /^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:=.*)?$/.exec(line);
    if (listEntry) {
      addContractEdge(builder, fileId, envContractId(listEntry[1]), "provides", filePath, index + 1);
      return;
    }
    const mapEntry = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:/.exec(line);
    if (mapEntry) {
      addContractEdge(builder, fileId, envContractId(mapEntry[1]), "provides", filePath, index + 1);
    }
  });
}

function collectNextConfig(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  const block = /\benv\s*:\s*\{([^}]*)\}/s.exec(text);
  if (!block) return;
  const body = block[1];
  const bodyOffset = block.index + block[0].indexOf(body);
  const lines = text.split("\n");
  const fileId = addEnvFileNode(builder, filePath, lines.length);
  const keyPattern = /([A-Za-z_][A-Za-z0-9_]*)\s*:/g;
  let match: RegExpExecArray | null;
  while ((match = keyPattern.exec(body)) !== null) {
    const line = text.slice(0, bodyOffset + match.index).split("\n").length;
    addContractEdge(builder, fileId, envContractId(match[1]), "provides", filePath, line);
  }
}

/**
 * Extract env-write contracts from plain-text project files.
 *
 * Reads `.env`, `.env.example`, `.env.local`, `turbo.json` (`env` and
 * `globalEnv`), docker-compose `environment` sections, and `next.config`
 * `env` keys below the project root. Only variable names and line numbers
 * are stored; values are never read into the graph.
 *
 * @param projectRoot Project root holding the env-write files.
 * @returns Contract and env-file nodes plus `provides` edges.
 */
export function extractEnvFileContracts(projectRoot: string | undefined): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const builder = createBuilder();
  if (projectRoot) {
    const root = resolve(projectRoot);
    collectDotEnv(builder, join(root, ".env"));
    collectDotEnv(builder, join(root, ".env.example"));
    collectDotEnv(builder, join(root, ".env.local"));
    collectTurboJson(builder, join(root, "turbo.json"));
    collectDockerCompose(builder, join(root, "docker-compose.yml"));
    collectDockerCompose(builder, join(root, "docker-compose.yaml"));
    collectNextConfig(builder, join(root, "next.config.js"));
    collectNextConfig(builder, join(root, "next.config.mjs"));
  }
  return { nodes: [...builder.nodes.values()], edges: [...builder.edges.values()] };
}

interface ContractEdgeRow {
  source: string;
  target: string;
  type: string;
  metadata: string | null;
  filePath: string | null;
  lineStart: number | null;
}

function edgeLocation(row: ContractEdgeRow): { file: string; line: number } {
  if (row.metadata) {
    try {
      const parsed = JSON.parse(row.metadata) as Partial<ContractEdgeMetadata>;
      if (typeof parsed.file === "string" && typeof parsed.line === "number") {
        return { file: parsed.file, line: parsed.line };
      }
    } catch {
      // Fall through to the source node location.
    }
  }
  return { file: row.filePath ?? "", line: row.lineStart ?? 1 };
}

function readUnresolvedCount(db: Database): number {
  const raw = getMeta(db, CONTRACT_UNRESOLVED_META_KEY);
  if (raw === undefined) return 0;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    let total = 0;
    for (const value of Object.values(parsed)) {
      if (typeof value === "number" && Number.isFinite(value)) total += value;
    }
    return total;
  } catch {
    return 0;
  }
}

function sortOrphans(orphans: ContractOrphan[]): ContractOrphan[] {
  return orphans.sort((left, right) =>
    left.contractId.localeCompare(right.contractId)
    || left.file.localeCompare(right.file)
    || left.line - right.line
  );
}

/**
 * Compute the contract section of the audit report.
 *
 * A contract with providers and consumers is matched. A provider without a
 * consumer is a dead-route (HTTP) or unread-env (env) orphan; a consumer
 * without a provider is an unserved-fetch (HTTP) or unset-env (env)
 * orphan. Allowed contract ids are suppressed from dead-route orphans
 * only. Each orphan entry carries the kind, contract id, file, and line of
 * one provider or consumer site.
 *
 * @param db Open graph database to inspect.
 * @param allow Contract ids excluded from dead-route orphans.
 * @returns Matched and unresolved counts plus orphan lists per kind.
 */
export function computeContractOrphans(
  db: Database,
  allow: ReadonlySet<string> = new Set(),
): ContractOrphansReport {
  const rows = db.prepare(`
    SELECT e.source AS source, e.target AS target, e.type AS type, e.metadata AS metadata,
           n.file_path AS filePath, n.line_start AS lineStart
    FROM edges e
    LEFT JOIN nodes n ON n.id = e.source
    WHERE e.type IN ('provides', 'consumes')
    ORDER BY e.target, e.source, e.type
  `).all() as ContractEdgeRow[];

  const byContract = new Map<string, { providers: ContractEdgeRow[]; consumers: ContractEdgeRow[] }>();
  for (const row of rows) {
    const entry = byContract.get(row.target) ?? { providers: [], consumers: [] };
    if (row.type === "provides") entry.providers.push(row);
    else entry.consumers.push(row);
    byContract.set(row.target, entry);
  }

  const report: ContractOrphansReport = {
    matched: 0,
    unresolved: readUnresolvedCount(db),
    deadRoutes: [],
    unservedFetches: [],
    unreadEnvs: [],
    unsetEnvs: [],
  };

  for (const [contractId, entry] of byContract) {
    if (entry.providers.length > 0 && entry.consumers.length > 0) {
      report.matched++;
      continue;
    }
    const isHttp = contractId.startsWith("http:");
    if (entry.providers.length > 0) {
      if (isHttp && allow.has(contractId)) continue;
      const kind: ContractOrphanKind = isHttp ? "dead-route" : "unread-env";
      const list = isHttp ? report.deadRoutes : report.unreadEnvs;
      for (const row of entry.providers) {
        const location = edgeLocation(row);
        list.push({ kind, contractId, file: location.file, line: location.line });
      }
    } else if (entry.consumers.length > 0) {
      const kind: ContractOrphanKind = isHttp ? "unserved-fetch" : "unset-env";
      const list = isHttp ? report.unservedFetches : report.unsetEnvs;
      for (const row of entry.consumers) {
        const location = edgeLocation(row);
        list.push({ kind, contractId, file: location.file, line: location.line });
      }
    }
  }

  sortOrphans(report.deadRoutes);
  sortOrphans(report.unservedFetches);
  sortOrphans(report.unreadEnvs);
  sortOrphans(report.unsetEnvs);
  return report;
}
