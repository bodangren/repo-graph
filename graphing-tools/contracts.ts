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
 *   `.env.example`, `.env.local`, `turbo.json` `env`/`globalEnv` and
 *   task-level `env` lists, docker-compose `environment` sections, and
 *   `next.config` `env` keys) provide them; `process.env.NAME` reads
 *   consume them.
 *
 * Audit-time matching pairs exact canonical ids first, then matches
 * literal fetch segments against parameter route patterns with the same
 * method and segment count. Graphs without the contract-layer
 * initialization marker report an incomplete diagnostic instead of
 * partial orphan results.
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

/**
 * Meta-table key marking a graph as fully scanned with contract tracking.
 *
 * Full-snapshot persistence sets it; bounded updates never do. When it is
 * absent the contract data may be partial (a pre-contract graph that
 * received a bounded update), so the audit reports an incomplete diagnostic
 * instead of orphan results.
 */
export const CONTRACT_LAYER_META_KEY = "contract_layer_initialized";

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
  /** True when the graph was fully scanned with contract tracking. */
  initialized: boolean;
  /** Diagnostic explaining an uninitialized contract layer. */
  diagnostic?: string;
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

/**
 * Read the static name of a property or accessor.
 *
 * Returns `undefined` for a computed name, because a computed key can name
 * any property.
 */
function staticPropertyName(nameNode: TsMorphNode): string | undefined {
  if (nameNode.getKind() === SyntaxKind.Identifier) return nameNode.getText();
  if (nameNode.getKind() === SyntaxKind.StringLiteral) {
    return nameNode.asKind(SyntaxKind.StringLiteral)!.getLiteralValue();
  }
  return undefined;
}

/**
 * Resolve the HTTP method of a fetch call from its options argument.
 *
 * The complete property list of the options object decides the result.
 * Returns "GET" when no options argument or no method property is present.
 * Returns the uppercased value for string-literal and no-substitution
 * template methods, including quoted `"method"` and `'method'` keys.
 * Returns `undefined` when the method cannot be determined statically:
 * non-literal options, a spread anywhere in the options object, a shorthand,
 * computed, or accessor `method` property, a repeated `method` property, or
 * a dynamic method value. A spread or an accessor can replace the method
 * property, so such a call is ambiguous.
 * Callers count `undefined` as unresolved instead of claiming a GET
 * dependency.
 */
function fetchMethod(call: CallExpression): string | undefined {
  const options = call.getArguments()[1];
  if (!options) return "GET";
  if (options.getKind() !== SyntaxKind.ObjectLiteralExpression) return undefined;
  const properties = options.asKind(SyntaxKind.ObjectLiteralExpression)!.getProperties();

  let method: string | undefined;
  let ambiguous = false;

  for (const property of properties) {
    // A spread can set or replace the method property.
    if (property.getKind() === SyntaxKind.SpreadAssignment) return undefined;

    if (property.getKind() === SyntaxKind.ShorthandPropertyAssignment) {
      // A shorthand method reads a variable, so its value is dynamic.
      const shorthand = property.asKind(SyntaxKind.ShorthandPropertyAssignment)!;
      if (staticPropertyName(shorthand.getNameNode()) === "method") ambiguous = true;
      continue;
    }

    if (property.getKind() === SyntaxKind.GetAccessor || property.getKind() === SyntaxKind.SetAccessor) {
      // An accessor method computes its value when the object is read.
      const accessor = property.asKind(SyntaxKind.GetAccessor) ?? property.asKind(SyntaxKind.SetAccessor);
      const name = accessor ? staticPropertyName(accessor.getNameNode()) : undefined;
      if (name === undefined || name === "method") ambiguous = true;
      continue;
    }

    if (property.getKind() !== SyntaxKind.PropertyAssignment) continue;
    const assignment = property.asKind(SyntaxKind.PropertyAssignment)!;
    const name = staticPropertyName(assignment.getNameNode());
    // A computed key can name the method property.
    if (name === undefined) return undefined;
    if (name !== "method") continue;
    if (method !== undefined) {
      // A repeated method property leaves no single static value.
      ambiguous = true;
      continue;
    }
    const initializer = assignment.getInitializer();
    if (initializer?.getKind() === SyntaxKind.StringLiteral) {
      method = initializer.asKind(SyntaxKind.StringLiteral)!.getLiteralValue().toUpperCase();
    } else if (initializer?.getKind() === SyntaxKind.NoSubstitutionTemplateLiteral) {
      method = initializer.asKind(SyntaxKind.NoSubstitutionTemplateLiteral)!.getLiteralValue().toUpperCase();
    } else {
      ambiguous = true;
    }
  }

  if (ambiguous) return undefined;
  return method ?? "GET";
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
 * unresolved per file and produce no node, edge, or orphan. Fetch calls
 * whose method cannot be resolved statically are counted the same way.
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
      const method = fetchMethod(call);
      if (method === undefined) {
        unresolvedByFile[filePath] = (unresolvedByFile[filePath] ?? 0) + 1;
        continue;
      }
      addContractEdge(
        builder,
        resolveOwner(call),
        httpContractId(method, rawPath),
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

/**
 * Find the source line of every JSON array element that declares a name.
 *
 * Only array elements count, so a name that appears as an object value is
 * ignored. Each declaration keeps its own line, so a name declared in two
 * lists keeps two locations.
 */
function findArrayElementLines(text: string, name: string): number[] {
  const pattern = new RegExp(`(?:\\[|,)\\s*"${name}"(?=\\s*[,\\]])`, "g");
  const lines: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const offset = match.index + match[0].indexOf(`"${name}"`);
    lines.push(text.slice(0, offset).split("\n").length);
  }
  return lines;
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
  const record = parsed as { globalEnv?: unknown; env?: unknown; tasks?: unknown; pipeline?: unknown };
  const lists: unknown[] = [record.globalEnv, record.env];
  // Task-level env lists live under "tasks" (or the legacy "pipeline" key).
  for (const tasks of [record.tasks, record.pipeline]) {
    if (typeof tasks !== "object" || tasks === null) continue;
    for (const task of Object.values(tasks)) {
      if (typeof task !== "object" || task === null) continue;
      lists.push((task as { env?: unknown }).env);
    }
  }
  const usedLines = new Map<string, number>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const entry of list) {
      if (typeof entry !== "string" || !ENV_NAME_PATTERN.test(entry)) continue;
      const occurrences = findArrayElementLines(text, entry);
      const index = usedLines.get(entry) ?? 0;
      usedLines.set(entry, index + 1);
      const line = occurrences[index] ?? 1;
      addContractEdge(builder, fileId, envContractId(entry), "provides", filePath, line);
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

/**
 * Find the end of a quoted string that starts at `start`.
 *
 * @param text Source text to scan.
 * @param start Index of the opening quote.
 * @returns Index after the closing quote, or the end of the line for an
 *   unterminated string.
 */
function scanQuotedString(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === quote) return index + 1;
    if (char === "\n") return index;
    index++;
  }
  return text.length;
}

/**
 * Find the end of a template literal that starts at `start`.
 *
 * @param text Source text to scan.
 * @param start Index of the opening backtick.
 * @returns Index after the closing backtick.
 */
function scanTemplateLiteral(text: string, start: number): number {
  let index = start + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") return index + 1;
    if (char === "$" && text[index + 1] === "{") {
      index = scanInterpolation(text, index + 2);
      continue;
    }
    index++;
  }
  return text.length;
}

/**
 * Find the end of a `${ ... }` interpolation body that starts at `start`.
 *
 * @param text Source text to scan.
 * @param start Index after the opening brace.
 * @returns Index after the closing brace of the interpolation.
 */
function scanInterpolation(text: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "`") {
      index = scanTemplateLiteral(text, index);
      continue;
    }
    if (char === '"' || char === "'") {
      index = scanQuotedString(text, index);
      continue;
    }
    if (char === "{") {
      depth++;
      index++;
      continue;
    }
    if (char === "}") {
      depth--;
      index++;
      if (depth === 0) return index;
      continue;
    }
    index++;
  }
  return text.length;
}

/**
 * Mark every character of a source text as code or as string or comment text.
 *
 * String literals, template literals, and comments are not code. A key or a
 * brace inside such text never counts.
 *
 * @param text Source text to scan.
 * @returns Mask where `true` marks code and `false` marks other text.
 */
function buildCodeMask(text: string): boolean[] {
  const mask = new Array<boolean>(text.length).fill(true);
  let index = 0;
  while (index < text.length) {
    const char = text[index];
    const next = text[index + 1];
    if (char === "/" && next === "/") {
      const lineEnd = text.indexOf("\n", index);
      const stop = lineEnd === -1 ? text.length : lineEnd;
      for (let mark = index; mark < stop; mark++) mask[mark] = false;
      index = stop;
      continue;
    }
    if (char === "/" && next === "*") {
      const commentEnd = text.indexOf("*/", index + 2);
      const stop = commentEnd === -1 ? text.length : commentEnd + 2;
      for (let mark = index; mark < stop; mark++) mask[mark] = false;
      index = stop;
      continue;
    }
    if (char === '"' || char === "'") {
      const stop = scanQuotedString(text, index);
      for (let mark = index; mark < stop; mark++) mask[mark] = false;
      index = stop;
      continue;
    }
    if (char === "`") {
      const stop = scanTemplateLiteral(text, index);
      for (let mark = index; mark < stop; mark++) mask[mark] = false;
      index = stop;
      continue;
    }
    index++;
  }
  return mask;
}

/**
 * Find the brace that closes the object opened at `braceIndex`.
 *
 * @param text Source text to scan.
 * @param mask Code mask of the source text.
 * @param braceIndex Index of the opening brace.
 * @returns Index of the matching closing brace, or `undefined` when the
 *   object never closes.
 */
function findMatchingBrace(text: string, mask: boolean[], braceIndex: number): number | undefined {
  let depth = 0;
  for (let index = braceIndex; index < text.length; index++) {
    if (!mask[index]) continue;
    if (text[index] === "{") {
      depth++;
      continue;
    }
    if (text[index] === "}") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return undefined;
}

/** Offsets of the `env` object body inside a source text. */
interface EnvObjectRange {
  /** Index after the opening brace. */
  start: number;
  /** Index of the matching closing brace. */
  end: number;
}

/**
 * Find the `env` object of a `next.config` file.
 *
 * @param text Source text to scan.
 * @param mask Code mask of the source text.
 * @returns Offsets of the `env` object body, or `undefined` when the file has
 *   no `env` object.
 */
function findEnvObject(text: string, mask: boolean[]): EnvObjectRange | undefined {
  const pattern = /\benv\s*:\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const braceIndex = match.index + match[0].lastIndexOf("{");
    if (!mask[match.index] || !mask[braceIndex]) continue;
    const end = findMatchingBrace(text, mask, braceIndex);
    if (end === undefined) continue;
    return { start: braceIndex + 1, end };
  }
  return undefined;
}

/** One env key read from a `next.config` `env` object. */
interface EnvObjectKey {
  /** Env variable name of the key. */
  name: string;
  /** Source line of the key. */
  line: number;
}

/**
 * Skip whitespace from `index`.
 *
 * @param text Source text to scan.
 * @param index Index to start at.
 * @param end Index to stop before.
 * @returns Index of the first non-whitespace character.
 */
function skipWhitespace(text: string, index: number, end: number): number {
  let cursor = index;
  while (cursor < end && /\s/.test(text[cursor])) cursor++;
  return cursor;
}

/**
 * Read the key of one entry of an object literal.
 *
 * The key may be a bare identifier, a single-quoted name, or a double-quoted
 * name. A name that is not an env variable shape is rejected.
 *
 * @param text Source text to scan.
 * @param index Index of the first character of the key.
 * @param end Index to stop before.
 * @returns The key name, its source offset, and the offset after the colon,
 *   or `undefined` when the entry has no env key.
 */
function readEntryKey(
  text: string,
  index: number,
  end: number,
): { name: string; offset: number; valueStart: number } | undefined {
  const cursor = skipWhitespace(text, index, end);
  if (cursor >= end) return undefined;
  const char = text[cursor];
  let name: string;
  let afterKey: number;
  if (char === '"' || char === "'") {
    const close = scanQuotedString(text, cursor);
    name = text.slice(cursor + 1, close - 1);
    afterKey = close;
  } else if (/[A-Za-z_$]/.test(char)) {
    let scan = cursor;
    while (scan < end && /[A-Za-z0-9_$]/.test(text[scan])) scan++;
    name = text.slice(cursor, scan);
    afterKey = scan;
  } else {
    return undefined;
  }
  const colon = skipWhitespace(text, afterKey, end);
  if (text[colon] !== ":") return undefined;
  if (!ENV_NAME_PATTERN.test(name)) return undefined;
  return { name, offset: cursor, valueStart: colon + 1 };
}

/**
 * Read the top-level keys of a `next.config` `env` object.
 *
 * Only keys at the entry position of the `env` object count. String values,
 * template values, and comments never name a key, and nested objects and
 * arrays are skipped by brace and bracket depth.
 *
 * @param text Source text to scan.
 * @param mask Code mask of the source text.
 * @param start Index after the opening brace of the `env` object.
 * @param end Index of the matching closing brace.
 * @returns Env keys with their source lines.
 */
function readEnvObjectKeys(text: string, mask: boolean[], start: number, end: number): EnvObjectKey[] {
  const keys: EnvObjectKey[] = [];
  let index = start;
  let depth = 0;
  let atEntryStart = true;
  while (index < end) {
    if (!mask[index]) {
      index++;
      continue;
    }
    const char = text[index];
    if (char === "," && depth === 0) {
      atEntryStart = true;
      index++;
      continue;
    }
    if (char === "{" || char === "[" || char === "(") {
      depth++;
      atEntryStart = false;
      index++;
      continue;
    }
    if (char === "}" || char === "]" || char === ")") {
      depth--;
      atEntryStart = false;
      index++;
      continue;
    }
    if (atEntryStart && depth === 0) {
      const key = readEntryKey(text, index, end);
      if (key) {
        keys.push({ name: key.name, line: text.slice(0, key.offset).split("\n").length });
        index = key.valueStart;
        atEntryStart = false;
        continue;
      }
    }
    if (!/\s/.test(char)) atEntryStart = false;
    index++;
  }
  return keys;
}

/**
 * Collect env keys from a `next.config` `env` object.
 *
 * Only real keys of the `env` object count. String values, template values,
 * and comments are skipped, so a value such as `'{"alpha":1}'` never names a
 * key.
 */
function collectNextConfig(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  const mask = buildCodeMask(text);
  const envObject = findEnvObject(text, mask);
  if (!envObject) return;
  const lines = text.split("\n");
  const fileId = addEnvFileNode(builder, filePath, lines.length);
  for (const key of readEnvObjectKeys(text, mask, envObject.start, envObject.end)) {
    addContractEdge(builder, fileId, envContractId(key.name), "provides", filePath, key.line);
  }
}

/**
 * Extract env-write contracts from plain-text project files.
 *
 * Reads `.env`, `.env.example`, `.env.local`, `turbo.json` (`env`,
 * `globalEnv`, and task-level `env` lists under `tasks` or `pipeline`),
 * docker-compose `environment` sections, and `next.config` `env` keys
 * (`.js`, `.mjs`, and `.ts`) below the project root. Only variable names
 * and line numbers are stored; values are never read into the graph.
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
    collectNextConfig(builder, join(root, "next.config.ts"));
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

interface HttpContractPattern {
  method: string;
  segments: string[];
}

function parseHttpContractId(contractId: string): HttpContractPattern | undefined {
  if (!contractId.startsWith("http:")) return undefined;
  const rest = contractId.slice("http:".length);
  const separator = rest.indexOf(" ");
  if (separator <= 0) return undefined;
  const routePath = rest.slice(separator + 1);
  if (!routePath.startsWith("/")) return undefined;
  return {
    method: rest.slice(0, separator),
    segments: routePath.split("/").filter((segment) => segment.length > 0),
  };
}

/**
 * True when a consumer path matches a provider route pattern: same segment
 * count, and every segment is equal or the provider segment is a parameter
 * (`{}`). A literal consumer segment therefore matches a parameter route
 * segment; a literal provider segment never matches a consumer parameter.
 */
function pathMatchesPattern(consumerSegments: readonly string[], providerSegments: readonly string[]): boolean {
  if (consumerSegments.length !== providerSegments.length) return false;
  return consumerSegments.every((segment, index) => segment === providerSegments[index] || providerSegments[index] === "{}");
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
 * HTTP matching happens in two passes. Exact canonical ids match first.
 * Then a consumer with no exact provider is matched against provider route
 * patterns with the same method and segment count, where a literal
 * consumer segment matches a parameter (`{}`) provider segment. The most
 * specific (most literal segments) provider pattern is credited, so both
 * sides count as matched instead of becoming orphans.
 *
 * When the graph has no contract-layer initialization marker (a graph
 * written before contract tracking, possibly updated since), the stored
 * contract data may be partial. The report then carries
 * `initialized: false` with a diagnostic and empty counts instead of
 * partial orphan results; a full scan initializes the layer.
 *
 * @param db Open graph database to inspect.
 * @param allow Contract ids excluded from dead-route orphans.
 * @returns Matched and unresolved counts plus orphan lists per kind.
 */
export function computeContractOrphans(
  db: Database,
  allow: ReadonlySet<string> = new Set(),
): ContractOrphansReport {
  if (getMeta(db, CONTRACT_LAYER_META_KEY) === undefined) {
    return {
      matched: 0,
      unresolved: 0,
      deadRoutes: [],
      unservedFetches: [],
      unreadEnvs: [],
      unsetEnvs: [],
      initialized: false,
      diagnostic: "contract layer not initialized: run a full scan before trusting contract orphan reports",
    };
  }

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
    initialized: true,
  };

  // Second matching pass: credit HTTP consumers that have no exact provider
  // to the most specific provider route pattern with the same method and
  // segment count, where literal consumer segments match parameter
  // provider segments.
  const providerPatterns: Array<{ id: string; pattern: HttpContractPattern; literals: number }> = [];
  for (const [contractId, entry] of byContract) {
    if (entry.providers.length === 0) continue;
    const pattern = parseHttpContractId(contractId);
    if (!pattern) continue;
    providerPatterns.push({
      id: contractId,
      pattern,
      literals: pattern.segments.filter((segment) => segment !== "{}").length,
    });
  }
  const patternProviders = new Map<string, string>();
  const patternConsumerCounts = new Map<string, number>();
  for (const [contractId, entry] of byContract) {
    if (entry.consumers.length === 0 || entry.providers.length > 0) continue;
    const pattern = parseHttpContractId(contractId);
    if (!pattern) continue;
    let best: { id: string; literals: number } | undefined;
    for (const candidate of providerPatterns) {
      if (candidate.pattern.method !== pattern.method) continue;
      if (!pathMatchesPattern(pattern.segments, candidate.pattern.segments)) continue;
      if (!best || candidate.literals > best.literals || (candidate.literals === best.literals && candidate.id < best.id)) {
        best = { id: candidate.id, literals: candidate.literals };
      }
    }
    if (best) {
      patternProviders.set(contractId, best.id);
      patternConsumerCounts.set(best.id, (patternConsumerCounts.get(best.id) ?? 0) + entry.consumers.length);
    }
  }

  for (const [contractId, entry] of byContract) {
    const hasProvider = entry.providers.length > 0 || patternProviders.has(contractId);
    const hasConsumer = entry.consumers.length > 0 || (patternConsumerCounts.get(contractId) ?? 0) > 0;
    if (hasProvider && hasConsumer) {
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
