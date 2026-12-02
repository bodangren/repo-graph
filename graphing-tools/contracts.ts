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

/** Lexical token kinds the `next.config` env scanner needs. */
type ConfigTokenKind = "ident" | "string" | "template" | "regex" | "number" | "punct";

/** One lexical token of a `next.config` source text. */
interface ConfigToken {
  /** Token kind. */
  kind: ConfigTokenKind;
  /** Identifier name, string body, number text, or the punctuation character. */
  value: string;
  /** Index of the first character. */
  start: number;
  /** Index after the last character. */
  end: number;
}

/** One open template literal during tokenization. */
interface TemplateFrame {
  /** Index of the opening backtick. */
  start: number;
  /** Interpolation brace depth, or `null` while in template text. */
  braceDepth: number | null;
}

/** Maximum template nesting depth the scanner accepts. */
const MAX_TEMPLATE_NESTING = 10000;

/** Punctuation that may come before a regex literal. */
const REGEX_PREFIX_PUNCTUATION = new Set([
  "(", "[", "{", ",", ":", "=", "!", "&", "|", "?", ";", "+", "-", "*", "%", "<", ">", "^", "~",
]);

/** Keywords that may come before a regex literal. */
const REGEX_PREFIX_KEYWORDS = new Set([
  "return", "typeof", "case", "delete", "void", "instanceof", "in", "of", "yield", "await",
]);

/**
 * Test whether a character is JavaScript whitespace.
 *
 * @param char Character to test.
 * @returns True when the character is whitespace.
 */
function isConfigWhitespace(char: string): boolean {
  return char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f" || char === "\v";
}

/**
 * Test whether a character can start an identifier.
 *
 * @param char Character to test.
 * @returns True for a letter, `_`, or `$`.
 */
function isIdentifierStart(char: string): boolean {
  return /[A-Za-z_$]/.test(char);
}

/**
 * Test whether a character can continue an identifier.
 *
 * @param char Character to test.
 * @returns True for a letter, digit, `_`, or `$`.
 */
function isIdentifierPart(char: string): boolean {
  return /[A-Za-z0-9_$]/.test(char);
}

/**
 * Test whether a token is the given identifier.
 *
 * @param token Token to test, possibly absent.
 * @param value Expected identifier name.
 * @returns True when the token is that identifier.
 */
function isIdentToken(token: ConfigToken | undefined, value: string): boolean {
  return token !== undefined && token.kind === "ident" && token.value === value;
}

/**
 * Test whether a token is the given punctuation character.
 *
 * @param token Token to test, possibly absent.
 * @param value Expected punctuation character.
 * @returns True when the token is that punctuation character.
 */
function isPunctToken(token: ConfigToken | undefined, value: string): boolean {
  return token !== undefined && token.kind === "punct" && token.value === value;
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
 * Find the end of a regex literal that starts at `start`.
 *
 * The literal is only a regex when it closes on the same line. A newline
 * before the closing slash means the slash is division, so the caller keeps it
 * as punctuation.
 *
 * @param text Source text to scan.
 * @param start Index of the opening slash.
 * @returns Index after the closing slash and flags, or `undefined` when the
 *   slash is not a regex start.
 */
function scanRegexLiteral(text: string, start: number): number | undefined {
  let index = start + 1;
  let inCharacterClass = false;
  while (index < text.length) {
    const char = text[index];
    if (char === "\n" || char === "\r") return undefined;
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "[") {
      inCharacterClass = true;
      index++;
      continue;
    }
    if (char === "]") {
      inCharacterClass = false;
      index++;
      continue;
    }
    if (char === "/" && !inCharacterClass) {
      index++;
      while (index < text.length && /[A-Za-z]/.test(text[index])) index++;
      return index;
    }
    index++;
  }
  return undefined;
}

/**
 * Test whether a slash after `previous` starts a regex literal.
 *
 * The heuristic follows JavaScript grammar: a regex starts after an operator,
 * an opening bracket, a comma, a colon, a question mark, a semicolon, or a
 * keyword such as `return`. Anywhere else the slash is division.
 *
 * @param previous Token before the slash, or `undefined` at the file start.
 * @returns True when a regex literal may start here.
 */
function canStartRegex(previous: ConfigToken | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === "punct") return REGEX_PREFIX_PUNCTUATION.has(previous.value);
  if (previous.kind === "ident") return REGEX_PREFIX_KEYWORDS.has(previous.value);
  return false;
}

/**
 * Split a `next.config` source text into tokens in one iterative pass.
 *
 * The pass uses an explicit stack for template interpolation depth, so deep
 * nesting never recurses. It classifies strings, template literals, regex
 * literals, line comments, and block comments. Template literals are opaque
 * tokens: their text and interpolations never name a key or a brace. When the
 * nesting passes `MAX_TEMPLATE_NESTING` the pass returns `undefined` and the
 * caller emits no env keys for the file.
 *
 * @param text Source text to tokenize.
 * @returns Tokens of the file, or `undefined` when the input is too deep.
 */
function tokenizeConfigSource(text: string): ConfigToken[] | undefined {
  const tokens: ConfigToken[] = [];
  const frames: TemplateFrame[] = [];
  let index = 0;
  let previous: ConfigToken | undefined;
  const emit = (token: ConfigToken): void => {
    if (frames.length === 0) tokens.push(token);
    previous = token;
  };
  while (index < text.length) {
    const frame = frames[frames.length - 1];
    if (frame !== undefined && frame.braceDepth === null) {
      const char = text[index];
      if (char === "\\") {
        index += 2;
        continue;
      }
      if (char === "`") {
        const start = frame.start;
        frames.pop();
        emit({ kind: "template", value: "", start, end: index + 1 });
        index++;
        continue;
      }
      if (char === "$" && text[index + 1] === "{") {
        frame.braceDepth = 1;
        previous = { kind: "punct", value: "{", start: index, end: index + 2 };
        index += 2;
        continue;
      }
      index++;
      continue;
    }
    const char = text[index];
    if (isConfigWhitespace(char)) {
      index++;
      continue;
    }
    if (char === "/" && text[index + 1] === "/") {
      const lineEnd = text.indexOf("\n", index);
      index = lineEnd === -1 ? text.length : lineEnd;
      continue;
    }
    if (char === "/" && text[index + 1] === "*") {
      const commentEnd = text.indexOf("*/", index + 2);
      index = commentEnd === -1 ? text.length : commentEnd + 2;
      continue;
    }
    if (char === '"' || char === "'") {
      const end = scanQuotedString(text, index);
      emit({ kind: "string", value: text.slice(index + 1, Math.max(index + 1, end - 1)), start: index, end });
      index = end;
      continue;
    }
    if (char === "`") {
      if (frames.length >= MAX_TEMPLATE_NESTING) return undefined;
      frames.push({ start: index, braceDepth: null });
      index++;
      continue;
    }
    if (char === "/" && canStartRegex(previous)) {
      const end = scanRegexLiteral(text, index);
      if (end !== undefined) {
        emit({ kind: "regex", value: "", start: index, end });
        index = end;
        continue;
      }
    }
    if (isIdentifierStart(char)) {
      let end = index + 1;
      while (end < text.length && isIdentifierPart(text[end])) end++;
      emit({ kind: "ident", value: text.slice(index, end), start: index, end });
      index = end;
      continue;
    }
    if (char >= "0" && char <= "9") {
      let end = index + 1;
      while (end < text.length && /[0-9A-Za-z_.]/.test(text[end])) end++;
      emit({ kind: "number", value: text.slice(index, end), start: index, end });
      index = end;
      continue;
    }
    if (frame !== undefined && frame.braceDepth !== null) {
      if (char === "{") {
        frame.braceDepth++;
        index++;
        continue;
      }
      if (char === "}") {
        frame.braceDepth--;
        if (frame.braceDepth === 0) frame.braceDepth = null;
        index++;
        continue;
      }
    }
    emit({ kind: "punct", value: char, start: index, end: index + 1 });
    index++;
  }
  return tokens;
}

/**
 * Compute the brace depth before each token.
 *
 * Only `{` and `}` tokens change the depth. Template literals, strings, and
 * regex literals are opaque tokens, so their braces never count.
 *
 * @param tokens Tokens of a source text.
 * @returns Brace depth before each token.
 */
function computeBraceDepths(tokens: ConfigToken[]): number[] {
  const depths = new Array<number>(tokens.length).fill(0);
  let depth = 0;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.kind === "punct" && token.value === "}") depth = Math.max(0, depth - 1);
    depths[index] = depth;
    if (token.kind === "punct" && token.value === "{") depth++;
  }
  return depths;
}

/**
 * Find the exported config object of a `next.config` file.
 *
 * Accepts `module.exports = ...` and `export default ...`. The expression is
 * an object literal, an identifier bound to a top-level `const`, `let`, or
 * `var` object literal, or one call wrapper such as `withX({ ... })`.
 *
 * @param tokens Tokens of a source text.
 * @returns Index of the opening brace of the config object, or `undefined`.
 */
function findConfigObjectStart(tokens: ConfigToken[]): number | undefined {
  const depths = computeBraceDepths(tokens);
  for (let index = 0; index < tokens.length; index++) {
    if (depths[index] !== 0) continue;
    const token = tokens[index];
    if (token.kind !== "ident") continue;
    if (token.value === "export" && isIdentToken(tokens[index + 1], "default")) {
      return resolveConfigExpression(tokens, depths, index + 2, 0);
    }
    if (
      token.value === "module"
      && isPunctToken(tokens[index + 1], ".")
      && isIdentToken(tokens[index + 2], "exports")
      && isPunctToken(tokens[index + 3], "=")
    ) {
      return resolveConfigExpression(tokens, depths, index + 4, 0);
    }
  }
  return undefined;
}

/**
 * Resolve one config expression to an object literal brace.
 *
 * @param tokens Tokens of a source text.
 * @param depths Brace depth before each token.
 * @param index Index of the first token of the expression.
 * @param hops Number of identifier resolutions already taken.
 * @returns Index of the opening brace, or `undefined`.
 */
function resolveConfigExpression(
  tokens: ConfigToken[],
  depths: number[],
  index: number,
  hops: number,
): number | undefined {
  if (hops > 4) return undefined;
  const token = tokens[index];
  if (token === undefined) return undefined;
  if (token.kind === "punct" && token.value === "{") return index;
  if (token.kind !== "ident") return undefined;
  if (token.value === "function" || token.value === "class" || token.value === "async") return undefined;
  if (isPunctToken(tokens[index + 1], "(")) {
    const wrapped = tokens[index + 2];
    if (wrapped !== undefined && wrapped.kind === "punct" && wrapped.value === "{") return index + 2;
    return undefined;
  }
  return resolveConfigIdentifier(tokens, depths, token.value, hops + 1);
}

/**
 * Resolve a top-level variable name to its object literal brace.
 *
 * The declaration may carry a TypeScript type annotation before `=`.
 *
 * @param tokens Tokens of a source text.
 * @param depths Brace depth before each token.
 * @param name Variable name to resolve.
 * @param hops Number of identifier resolutions already taken.
 * @returns Index of the opening brace, or `undefined`.
 */
function resolveConfigIdentifier(
  tokens: ConfigToken[],
  depths: number[],
  name: string,
  hops: number,
): number | undefined {
  if (hops > 4) return undefined;
  for (let index = 0; index < tokens.length; index++) {
    if (depths[index] !== 0) continue;
    const token = tokens[index];
    if (token.kind !== "ident") continue;
    if (token.value !== "const" && token.value !== "let" && token.value !== "var") continue;
    const nameToken = tokens[index + 1];
    if (nameToken === undefined || nameToken.kind !== "ident" || nameToken.value !== name) continue;
    let equals = index + 2;
    while (equals < tokens.length) {
      if (depths[equals] === 0) {
        if (isPunctToken(tokens[equals], "=")) break;
        if (isPunctToken(tokens[equals], ";")) {
          equals = tokens.length;
          break;
        }
      }
      equals++;
    }
    if (equals >= tokens.length) continue;
    return resolveConfigExpression(tokens, depths, equals + 1, hops);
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
 * Find the index of the bracket that closes the one at `open`.
 *
 * Braces, brackets, and parentheses all count. Strings, templates, regex
 * literals, and comments are never tokens of their own bracket kind, so their
 * text never counts.
 *
 * @param tokens Tokens of a source text.
 * @param open Index of the opening `{`, `[`, or `(` token.
 * @returns Index of the matching closing token, or the token count when the
 *   source ends first.
 */
function findClosingToken(tokens: ConfigToken[], open: number): number {
  let depth = 0;
  for (let index = open; index < tokens.length; index++) {
    const token = tokens[index];
    if (token.kind !== "punct") continue;
    if (token.value === "{" || token.value === "[" || token.value === "(") depth++;
    else if (token.value === "}" || token.value === "]" || token.value === ")") {
      depth--;
      if (depth === 0) return index;
    }
  }
  return tokens.length;
}

/**
 * Read the name of a property key token.
 *
 * @param token Token that may be a bare or quoted key.
 * @returns The key name, or `undefined` when the token is not a key.
 */
function propertyKeyName(token: ConfigToken | undefined): string | undefined {
  if (token === undefined) return undefined;
  if (token.kind === "ident" || token.kind === "string") return token.value;
  return undefined;
}

/**
 * List the `name: value` entries at depth 1 of an object literal.
 *
 * Spread entries, shorthand properties, methods, and nested entries are
 * skipped. A comment between the key and the colon never reaches the token
 * list, so it does not block the entry.
 *
 * @param tokens Tokens of a source text.
 * @param open Index of the opening brace of the object literal.
 * @param close Index of the closing brace of the object literal.
 * @returns For each entry, the key token index and the key name.
 */
function listObjectEntries(
  tokens: ConfigToken[],
  open: number,
  close: number,
): Array<{ index: number; name: string }> {
  const entries: Array<{ index: number; name: string }> = [];
  let depth = 0;
  let atEntryStart = false;
  for (let index = open; index < close; index++) {
    const token = tokens[index];
    if (token.kind === "punct") {
      if (token.value === "{" || token.value === "[" || token.value === "(") {
        depth++;
        atEntryStart = depth === 1;
        continue;
      }
      if (token.value === "}" || token.value === "]" || token.value === ")") {
        depth--;
        atEntryStart = false;
        continue;
      }
      if (token.value === "," && depth === 1) {
        atEntryStart = true;
        continue;
      }
    }
    if (atEntryStart && depth === 1) {
      const name = propertyKeyName(token);
      if (name !== undefined && isPunctToken(tokens[index + 1], ":")) entries.push({ index, name });
    }
    atEntryStart = false;
  }
  return entries;
}

/**
 * Read the env keys of the exported `next.config` object.
 *
 * Only the top-level `env` property of the exported config object counts.
 * Only keys at depth 1 of that env object count.
 *
 * @param text Source text of the config file.
 * @returns Env keys with their source lines, or `undefined` when the file has
 *   no readable config `env` object.
 */
function readConfigEnvKeys(text: string): EnvObjectKey[] | undefined {
  const tokens = tokenizeConfigSource(text);
  if (tokens === undefined) return undefined;
  const configOpen = findConfigObjectStart(tokens);
  if (configOpen === undefined) return undefined;
  const configClose = findClosingToken(tokens, configOpen);
  const envEntry = listObjectEntries(tokens, configOpen, configClose).find((entry) => entry.name === "env");
  if (envEntry === undefined) return undefined;
  const envOpen = envEntry.index + 2;
  if (!isPunctToken(tokens[envOpen], "{")) return undefined;
  const envClose = findClosingToken(tokens, envOpen);
  const keys: EnvObjectKey[] = [];
  for (const entry of listObjectEntries(tokens, envOpen, envClose)) {
    if (!ENV_NAME_PATTERN.test(entry.name)) continue;
    let line = 1;
    const offset = tokens[entry.index].start;
    for (let cursor = text.indexOf("\n"); cursor !== -1 && cursor < offset; cursor = text.indexOf("\n", cursor + 1)) line++;
    keys.push({ name: entry.name, line });
  }
  return keys;
}

/**
 * Collect env keys from the `env` property of a `next.config` file.
 *
 * Only real keys of the exported config `env` object count. String values,
 * template values, regex literals, and comments are skipped, so a value such
 * as `'{"alpha":1}'` never names a key. A file nested past the tokenizer
 * limit gives no keys and never throws.
 *
 * @param builder Contract graph builder.
 * @param filePath Absolute path of the config file.
 */
function collectNextConfig(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  const keys = readConfigEnvKeys(text);
  if (keys === undefined) return;
  const lines = text.split("\n");
  const fileId = addEnvFileNode(builder, filePath, lines.length);
  for (const key of keys) {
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
