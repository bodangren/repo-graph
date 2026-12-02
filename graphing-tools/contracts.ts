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
import { SyntaxKind, ts, type CallExpression, type Node as TsMorphNode, type SourceFile, type TemplateExpression } from "ts-morph";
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

/** One env key read from a `next.config` `env` object. */
interface EnvObjectKey {
  /** Env variable name of the key. */
  name: string;
  /** Source line of the key. */
  line: number;
}

/** The `env` property of an object value: ambiguous, not an object, or a key list. */
type ConfigEnvState = "ambiguous" | "opaque" | { keys: EnvObjectKey[] };

/** Static facts about one object literal, taken when the program reaches it. */
interface ConfigObjectInfo {
  /** Static env-name keys in order, with spreads of known objects merged in. */
  keys: EnvObjectKey[];
  /** The `env` property after every later property, spread, and assignment, or `undefined` when absent. */
  env: ConfigEnvState | undefined;
}

/** A known object, or `null` when the value cannot be resolved. */
type ConfigValue = ConfigObjectInfo | null;

/**
 * Read the text of a static property name.
 *
 * @param name Property name node.
 * @returns Decoded name text, or `undefined` for a dynamic or private name.
 */
function configPropertyName(name: ts.PropertyName): string | undefined {
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name) || ts.isNoSubstitutionTemplateLiteral(name)) {
    return name.text;
  }
  if (ts.isComputedPropertyName(name)) {
    const inner = unwrapConfigExpression(name.expression);
    if (ts.isStringLiteral(inner) || ts.isNumericLiteral(inner) || ts.isNoSubstitutionTemplateLiteral(inner)) {
      return inner.text;
    }
  }
  return undefined;
}

/**
 * Strip parentheses, type casts, `satisfies`, and non-null assertions.
 *
 * @param expression Expression to unwrap.
 * @returns The inner expression.
 */
function unwrapConfigExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current)
    || ts.isAsExpression(current)
    || ts.isSatisfiesExpression(current)
    || ts.isNonNullExpression(current)
    || ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
}

/**
 * Test whether a node is the identifier with the given name.
 *
 * @param node Node to test.
 * @param name Expected identifier text.
 * @returns True for that identifier.
 */
function isIdentifierNamed(node: ts.Node, name: string): boolean {
  return ts.isIdentifier(node) && node.text === name;
}

/**
 * Test whether a node is the member path `module.exports` or `module["exports"]`.
 *
 * @param node Node to test.
 * @returns True for `module.exports`.
 */
function isModuleExportsAccess(node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression {
  if (ts.isPropertyAccessExpression(node)) {
    return isIdentifierNamed(node.expression, "module") && node.name.text === "exports";
  }
  if (ts.isElementAccessExpression(node)) {
    const key = node.argumentExpression;
    return isIdentifierNamed(node.expression, "module")
      && (ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key))
      && key.text === "exports";
  }
  return false;
}

/**
 * Collect the identifiers a binding pattern declares.
 *
 * @param name Binding name or pattern.
 * @returns Declared names.
 */
function bindingNames(name: ts.BindingName): string[] {
  const names: string[] = [];
  const stack: ts.BindingName[] = [name];
  while (stack.length > 0) {
    const current = stack.pop() as ts.BindingName;
    if (ts.isIdentifier(current)) {
      names.push(current.text);
      continue;
    }
    for (const element of current.elements) {
      if (ts.isBindingElement(element)) stack.push(element.name);
    }
  }
  return names;
}

/**
 * Test whether a declaration list declares block-scoped names (`let` or `const`).
 *
 * @param list Declaration list to test.
 * @returns True for `let` and `const`.
 */
function isBlockScopedList(list: ts.VariableDeclarationList): boolean {
  return (list.flags & (ts.NodeFlags.Let | ts.NodeFlags.Const)) !== 0;
}

/**
 * Test whether a block-like scope declares a name of its own.
 *
 * @param block Block whose statements are listed.
 * @param name Name to look for.
 * @returns True when the block declares the name with `let`, `const`, `class`, or, in a function body, `var` or `function`.
 */
function blockDeclaresName(block: ts.Block, name: string): boolean {
  const isFunctionBody = block.parent !== undefined && ts.isFunctionLike(block.parent);
  for (const statement of block.statements) {
    if (ts.isVariableStatement(statement)) {
      if (!isBlockScopedList(statement.declarationList) && !isFunctionBody) continue;
      for (const declaration of statement.declarationList.declarations) {
        if (bindingNames(declaration.name).includes(name)) return true;
      }
    } else if (ts.isClassDeclaration(statement) && statement.name?.text === name) {
      return true;
    } else if (isFunctionBody && ts.isFunctionDeclaration(statement) && statement.name?.text === name) {
      return true;
    }
  }
  return false;
}

/**
 * Test whether a reference is bound by a scope below the top level.
 *
 * Only a proven inner binding counts: a parameter, a `let` or `const` in an
 * enclosing block or loop head, a `catch` variable, or a function-body
 * declaration. Anything else keeps the name bound to the top-level binding.
 *
 * @param node Identifier reference.
 * @param name Name of the reference.
 * @returns True when an enclosing scope below the top level declares the name.
 */
function isShadowedBelowTopLevel(node: ts.Node, name: string): boolean {
  for (let scope: ts.Node | undefined = node.parent; scope !== undefined && !ts.isSourceFile(scope); scope = scope.parent) {
    if (ts.isFunctionLike(scope)) {
      if (scope.parameters.some((parameter) => bindingNames(parameter.name).includes(name))) return true;
      if (ts.isFunctionExpression(scope) && scope.name?.text === name) return true;
    } else if (ts.isBlock(scope)) {
      if (blockDeclaresName(scope, name)) return true;
    } else if (ts.isForStatement(scope) || ts.isForInStatement(scope) || ts.isForOfStatement(scope)) {
      const head = scope.initializer;
      if (head !== undefined && ts.isVariableDeclarationList(head) && isBlockScopedList(head)) {
        if (head.declarations.some((declaration) => bindingNames(declaration.name).includes(name))) return true;
      }
    } else if (ts.isCatchClause(scope) && scope.variableDeclaration) {
      if (bindingNames(scope.variableDeclaration.name).includes(name)) return true;
    }
  }
  return false;
}

/**
 * Test whether an identifier is a value reference, not a name being declared.
 *
 * @param node Identifier to test.
 * @returns True when the identifier reads or writes a binding.
 */
function isValueReference(node: ts.Identifier): boolean {
  const parent = node.parent;
  if (parent === undefined) return false;
  if (ts.isShorthandPropertyAssignment(parent)) return true;
  if (ts.isPropertyAccessExpression(parent) && parent.name === node) return false;
  if (ts.isBindingElement(parent) && (parent.name === node || parent.propertyName === node)) return false;
  if ((ts.isImportSpecifier(parent) || ts.isExportSpecifier(parent)) && parent.propertyName !== node) return false;
  if (ts.isLabeledStatement(parent) || ts.isBreakOrContinueStatement(parent)) return false;
  const named = parent as { name?: ts.Node };
  return named.name !== node;
}

/** Statement and expression kinds that evaluate once, in order, at the top level. */
function isPureConfigAncestor(node: ts.Node, handled: Set<ts.Node>, wrappers: Set<ts.Node>): boolean {
  return ts.isVariableStatement(node)
    || ts.isVariableDeclarationList(node)
    || ts.isVariableDeclaration(node)
    || ts.isExportAssignment(node)
    || ts.isExpressionStatement(node)
    || ts.isObjectLiteralExpression(node)
    || ts.isPropertyAssignment(node)
    || ts.isSpreadAssignment(node)
    || ts.isShorthandPropertyAssignment(node)
    || ts.isParenthesizedExpression(node)
    || ts.isAsExpression(node)
    || ts.isSatisfiesExpression(node)
    || ts.isNonNullExpression(node)
    || ts.isTypeAssertionExpression(node)
    || (ts.isBinaryExpression(node) && handled.has(node))
    || (ts.isCallExpression(node) && wrappers.has(node));
}

/** How a reference to a tracked object is used. */
type ObjectReferenceUse = "flow" | "target" | "member" | "unsafe";

/**
 * Classify one reference to a tracked object.
 *
 * `flow` is a proven way the object reaches the config: the export, a spread, the
 * value of an `env` property, the initializer of a top-level declaration, the
 * right side of a definite top-level assignment, or the first argument of a
 * transparent wrapper call. `target` is the left side of a definite top-level
 * assignment (`X = ...`, `X.env = ...`). `member` is any other `X.name` or
 * `X[key]` use. Every other use may pass the object to code the scan cannot
 * follow and is `unsafe`. A `flow` or `target` use needs every ancestor up to the
 * file to be a top-level evaluation step.
 *
 * @param reference Identifier or `module.exports` access.
 * @param handled Definite top-level assignments.
 * @param wrappers Transparent wrapper calls.
 * @returns The use of the reference.
 */
function classifyObjectReference(reference: ts.Node, handled: Set<ts.Node>, wrappers: Set<ts.Node>): ObjectReferenceUse {
  let current: ts.Node = reference;
  while (
    current.parent !== undefined
    && (ts.isParenthesizedExpression(current.parent) || ts.isAsExpression(current.parent) || ts.isSatisfiesExpression(current.parent)
      || ts.isNonNullExpression(current.parent) || ts.isTypeAssertionExpression(current.parent))
  ) {
    current = current.parent;
  }
  const parent = current.parent;
  if (parent === undefined) return "unsafe";
  let use: ObjectReferenceUse = "unsafe";
  if (ts.isExportAssignment(parent) || ts.isSpreadAssignment(parent)) {
    use = "flow";
  } else if (ts.isPropertyAssignment(parent)) {
    if (parent.initializer === current && configPropertyName(parent.name) === "env") use = "flow";
  } else if (ts.isShorthandPropertyAssignment(parent)) {
    if (parent.name.text === "env") use = "flow";
  } else if (ts.isVariableDeclaration(parent)) {
    if (parent.initializer === current && ts.isIdentifier(parent.name)) use = "flow";
  } else if (ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    if (handled.has(parent)) use = parent.right === current ? "flow" : "target";
  } else if (ts.isCallExpression(parent)) {
    if (parent.arguments[0] === current && wrappers.has(parent)) use = "flow";
  } else if (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) {
    if (parent.expression !== current) return "unsafe";
    const assignment = parent.parent;
    const isDefiniteTarget = assignment !== undefined
      && ts.isBinaryExpression(assignment)
      && assignment.left === parent
      && handled.has(assignment);
    if (!isDefiniteTarget) return "member";
    use = "target";
  }
  if (use === "unsafe") return use;
  const start = ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent) ? parent.parent : parent;
  for (let ancestor: ts.Node | undefined = start; ancestor !== undefined && !ts.isSourceFile(ancestor); ancestor = ancestor.parent) {
    if (!isPureConfigAncestor(ancestor, handled, wrappers)) return "unsafe";
  }
  return use;
}

/**
 * Test whether a parsed file uses syntax that only TypeScript accepts.
 *
 * The JavaScript script kind parses such syntax without a diagnostic, so a
 * `.js` config that holds it is not a valid JavaScript module.
 *
 * @param sourceFile Parsed file.
 * @returns True when any TypeScript-only node exists.
 */
function usesTypeScriptOnlySyntax(sourceFile: ts.SourceFile): boolean {
  const modifierKinds = new Set<ts.SyntaxKind>([
    ts.SyntaxKind.DeclareKeyword, ts.SyntaxKind.AbstractKeyword, ts.SyntaxKind.ReadonlyKeyword,
    ts.SyntaxKind.PublicKeyword, ts.SyntaxKind.PrivateKeyword, ts.SyntaxKind.ProtectedKeyword,
    ts.SyntaxKind.OverrideKeyword, ts.SyntaxKind.InKeyword, ts.SyntaxKind.OutKeyword,
  ]);
  const stack: ts.Node[] = [sourceFile];
  while (stack.length > 0) {
    const node = stack.pop() as ts.Node;
    if (
      ts.isAsExpression(node) || ts.isSatisfiesExpression(node) || ts.isNonNullExpression(node)
      || ts.isTypeAssertionExpression(node) || ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)
      || ts.isEnumDeclaration(node) || ts.isModuleDeclaration(node) || ts.isImportEqualsDeclaration(node)
      || ts.isImportTypeNode(node) || ts.isNamespaceExportDeclaration(node)
      || (ts.isExportAssignment(node) && node.isExportEquals === true)
      || (ts.isParameter(node) && node.questionToken !== undefined)
      || (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ImplementsKeyword)
    ) {
      return true;
    }
    const typed = node as { type?: ts.Node; typeParameters?: unknown; typeArguments?: unknown; exclamationToken?: unknown };
    if (typed.type !== undefined || typed.typeParameters !== undefined || typed.typeArguments !== undefined || typed.exclamationToken !== undefined) {
      return true;
    }
    if (
      (ts.isImportDeclaration(node) && node.importClause?.isTypeOnly)
      || (ts.isExportDeclaration(node) && node.isTypeOnly)
      || ((ts.isImportSpecifier(node) || ts.isExportSpecifier(node)) && node.isTypeOnly)
    ) {
      return true;
    }
    if (ts.canHaveModifiers(node) && (ts.getModifiers(node) ?? []).some((modifier) => modifierKinds.has(modifier.kind))) return true;
    ts.forEachChild(node, (child) => {
      stack.push(child);
    });
  }
  return false;
}

/**
 * Evaluate the exported config object of a parsed `next.config` file.
 *
 * The walk reads the top-level statements once, in order. It keeps the object
 * each top-level name holds at that point, so a later reassignment, a later
 * property, a later spread, and `module.exports.env = ...` replace earlier
 * values. A second pass over the whole file gives up when any reference to a
 * tracked object is not a proven safe form (a write, a delete, a call that
 * receives it, a nested assignment, or an alias). A form the walk cannot prove
 * gives `undefined`, never a guess.
 *
 * @param sourceFile Parsed config file.
 * @returns The config `env` keys, or `undefined` when no env object is provable.
 */
function evaluateConfigEnv(sourceFile: ts.SourceFile): EnvObjectKey[] | undefined {
  const infos = new Map<ts.ObjectLiteralExpression, ConfigObjectInfo>();
  const bindings = new Map<string, ConfigValue>();
  const objectNames = new Set<string>();
  const localFunctions = new Set<string>();
  const handled = new Set<ts.Node>();
  const wrappers = new Set<ts.Node>();
  let moduleExports: ConfigValue | undefined;
  let finalExport: ConfigValue | undefined;

  const lineOf = (node: ts.Node): number => sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;

  const bind = (name: string, value: ConfigValue): void => {
    bindings.set(name, value);
    if (value) objectNames.add(name);
  };

  for (const statement of sourceFile.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      localFunctions.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name) || !declaration.initializer) continue;
        const initializer = unwrapConfigExpression(declaration.initializer);
        if (ts.isFunctionExpression(initializer) || ts.isArrowFunction(initializer) || ts.isClassExpression(initializer)) {
          localFunctions.add(declaration.name.text);
        }
      }
    }
    const declared: string[] = [];
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) declared.push(...bindingNames(declaration.name));
    } else if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      declared.push(statement.name.text);
    } else if (ts.isImportDeclaration(statement) && statement.importClause?.name) {
      declared.push(statement.importClause.name.text);
    }
    if (declared.includes("module") || declared.includes("exports")) return undefined;
  }

  const currentExports = (): ConfigValue => {
    if (moduleExports === undefined) moduleExports = { keys: [], env: undefined };
    return moduleExports;
  };

  /** A call is a transparent wrapper only when a plain identifier that is not a local function is called. */
  const isTransparentWrapper = (call: ts.CallExpression): boolean => {
    let callee = unwrapConfigExpression(call.expression);
    while (ts.isCallExpression(callee)) callee = unwrapConfigExpression(callee.expression);
    return ts.isIdentifier(callee) && !localFunctions.has(callee.text);
  };

  const envStateOf = (expression: ts.Expression): ConfigEnvState => {
    const value = unwrapConfigExpression(expression);
    if (ts.isObjectLiteralExpression(value)) return { keys: infoOf(value).keys };
    if (ts.isIdentifier(value)) {
      const bound = bindings.get(value.text);
      if (bound) return { keys: bound.keys };
    }
    return "opaque";
  };

  const resolveValue = (expression: ts.Expression, allowCalls: boolean): ConfigValue => {
    let current = unwrapConfigExpression(expression);
    while (allowCalls && ts.isCallExpression(current)) {
      const first = current.arguments[0];
      if (first === undefined || ts.isSpreadElement(first) || !isTransparentWrapper(current)) return null;
      wrappers.add(current);
      current = unwrapConfigExpression(first);
    }
    if (ts.isObjectLiteralExpression(current)) return infoOf(current);
    if (ts.isIdentifier(current)) return bindings.get(current.text) ?? null;
    if (isModuleExportsAccess(current)) return currentExports();
    return null;
  };

  const infoOf = (literal: ts.ObjectLiteralExpression): ConfigObjectInfo => {
    const cached = infos.get(literal);
    if (cached) return cached;
    const info: ConfigObjectInfo = { keys: [], env: undefined };
    infos.set(literal, info);
    const keyMap = new Map<string, EnvObjectKey>();
    const addKey = (key: EnvObjectKey): void => {
      keyMap.delete(key.name);
      keyMap.set(key.name, key);
    };
    for (const property of literal.properties) {
      if (ts.isSpreadAssignment(property)) {
        const spread = resolveValue(property.expression, false);
        if (spread === null) {
          info.env = "ambiguous";
          continue;
        }
        for (const key of spread.keys) addKey(key);
        if (spread.env !== undefined) info.env = spread.env;
        continue;
      }
      if (ts.isShorthandPropertyAssignment(property) && property.name.text === "env") {
        const bound = bindings.get("env");
        info.env = bound ? { keys: bound.keys } : "opaque";
      }
      if (property.name === undefined) continue;
      const name = configPropertyName(property.name);
      if (name === undefined) {
        if (ts.isComputedPropertyName(property.name)) info.env = "ambiguous";
        continue;
      }
      if (name === "env" && !ts.isShorthandPropertyAssignment(property)) {
        info.env = ts.isPropertyAssignment(property) ? envStateOf(property.initializer) : "opaque";
      }
      if ((ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) && ENV_NAME_PATTERN.test(name)) {
        addKey({ name, line: lineOf(property.name) });
      }
    }
    info.keys = [...keyMap.values()];
    return info;
  };

  /** Resolve the exact forms `X.env` and `X["env"]` to the object `X` that holds the property. */
  const envAssignmentTarget = (left: ts.Expression): ConfigValue | undefined => {
    let base: ts.Expression;
    if (ts.isPropertyAccessExpression(left)) {
      if (left.name.text !== "env") return undefined;
      base = left.expression;
    } else if (ts.isElementAccessExpression(left)) {
      const key = unwrapConfigExpression(left.argumentExpression);
      if (!(ts.isStringLiteral(key) || ts.isNoSubstitutionTemplateLiteral(key)) || key.text !== "env") return undefined;
      base = left.expression;
    } else {
      return undefined;
    }
    if (ts.isIdentifier(base)) return bindings.has(base.text) ? bindings.get(base.text) ?? null : undefined;
    if (isModuleExportsAccess(base)) return currentExports();
    return undefined;
  };

  /** Apply a definite top-level `=` statement; return false for any other form. */
  const applyAssignment = (expression: ts.Expression): boolean => {
    const assignment = unwrapConfigExpression(expression);
    if (!ts.isBinaryExpression(assignment) || assignment.operatorToken.kind !== ts.SyntaxKind.EqualsToken) return false;
    const left = unwrapConfigExpression(assignment.left);
    if (ts.isIdentifier(left)) {
      bind(left.text, resolveValue(assignment.right, true));
      handled.add(assignment);
      return true;
    }
    if (isModuleExportsAccess(left)) {
      moduleExports = resolveValue(assignment.right, true);
      finalExport = moduleExports;
      handled.add(assignment);
      return true;
    }
    const target = envAssignmentTarget(left);
    if (target === undefined) return false;
    handled.add(assignment);
    if (target) {
      target.env = envStateOf(assignment.right);
      if (finalExport === undefined && target === moduleExports) finalExport = moduleExports;
    }
    return true;
  };

  const bindDeclarations = (list: ts.VariableDeclarationList): void => {
    const isVar = !isBlockScopedList(list);
    for (const declaration of list.declarations) {
      if (!ts.isIdentifier(declaration.name)) {
        for (const name of bindingNames(declaration.name)) bindings.set(name, null);
        continue;
      }
      const name = declaration.name.text;
      if (declaration.initializer) bind(name, resolveValue(declaration.initializer, true));
      else if (!(isVar && bindings.has(name))) bindings.set(name, null);
    }
  };

  for (const statement of sourceFile.statements) {
    if (ts.isVariableStatement(statement)) {
      bindDeclarations(statement.declarationList);
    } else if (ts.isExportAssignment(statement)) {
      finalExport = resolveValue(statement.expression, true);
    } else if (ts.isExpressionStatement(statement)) {
      applyAssignment(statement.expression);
    }
  }

  // Second pass over the whole file. A reference to a tracked object that is
  // not a proven use may write to it. A member use (`X.name`) is harmless only
  // when the object never flows toward the config.
  const flowed = new Set<string>(["module.exports"]);
  const memberRoots = new Set<string>();
  const stack: ts.Node[] = [sourceFile];
  while (stack.length > 0) {
    const node = stack.pop() as ts.Node;
    let rootName: string | undefined;
    if (ts.isIdentifier(node)) {
      if (isValueReference(node) && !isShadowedBelowTopLevel(node, node.text)) {
        if (node.text === "exports") return undefined;
        if (node.text === "module") {
          const parent = node.parent;
          if (!(parent !== undefined && isModuleExportsAccess(parent) && parent.expression === node)) return undefined;
        } else if (objectNames.has(node.text)) {
          // A name that is called holds a function, not a config object.
          const calledName = node.parent !== undefined && ts.isCallExpression(node.parent) && node.parent.expression === node;
          if (!calledName) rootName = node.text;
        }
      }
    } else if (isModuleExportsAccess(node) && !isShadowedBelowTopLevel(node, "module")) {
      rootName = "module.exports";
    }
    if (rootName !== undefined) {
      const use = classifyObjectReference(node, handled, wrappers);
      if (use === "unsafe") return undefined;
      if (use === "flow") flowed.add(rootName);
      else if (use === "member") memberRoots.add(rootName);
    }
    ts.forEachChild(node, (child) => {
      stack.push(child);
    });
  }
  for (const name of memberRoots) {
    if (flowed.has(name)) return undefined;
  }

  const config = finalExport ?? null;
  if (config === null) return undefined;
  const state = config.env;
  if (state === undefined || state === "ambiguous" || state === "opaque") return undefined;
  return state.keys;
}

/**
 * Read the env keys of the exported `next.config` object from its TypeScript AST.
 *
 * Supported: `export default <expr>`, `export = <expr>` (TypeScript files),
 * `module.exports = <expr>` and `module["exports"] = <expr>` as plain top-level
 * statements, and the definite replacements `X.env = {...}` and
 * `module.exports.env = {...}`, where `<expr>` is an object literal, a top-level
 * `const`, `let`, or `var` name (the last assignment before the export counts), or
 * a call whose callee is a plain identifier that is not a function declared in the
 * file, such as `withX({...})` or `withX(options)({...})`, with casts (TypeScript
 * files), `satisfies`, parentheses, and non-null assertions unwrapped. The last
 * `env` property or spread wins. Keys are identifiers, string keys (escapes
 * decoded), computed literal keys, and shorthand names; spreads of known objects
 * merge in.
 *
 * Unsupported forms give no keys. The scan is a whitelist: a function export,
 * `export { x as default }`, an `env` built by a call, a member call such as
 * `Object.assign`, a wrapper declared in the file, an unresolvable spread after
 * `env`, a module.exports write inside an expression or a nested statement, any
 * write, delete, call, alias, or read that touches the config or env object after
 * its definition, TypeScript-only syntax in a `.js`, `.mjs`, or `.cjs` file, a
 * syntax error, and a file the parser cannot handle without a stack overflow.
 * A wrapper call may rewrite `env` at run time; the scan does not model that.
 *
 * @param text Source text of the config file.
 * @param filePath Config file path; its extension picks the script kind.
 * @returns Env keys with their source lines and the file line count, or
 *   `undefined` when no env object is provable.
 */
function readConfigEnvKeys(text: string, filePath: string): { keys: EnvObjectKey[]; lineCount: number } | undefined {
  const isTypeScript = /\.[cm]?ts$/.test(filePath);
  try {
    const sourceFile = ts.createSourceFile(
      filePath,
      text,
      ts.ScriptTarget.Latest,
      true,
      isTypeScript ? ts.ScriptKind.TS : ts.ScriptKind.JS,
    );
    const syntaxErrors = (sourceFile as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics;
    if (syntaxErrors !== undefined && syntaxErrors.length > 0) return undefined;
    if (!isTypeScript && usesTypeScriptOnlySyntax(sourceFile)) return undefined;
    const keys = evaluateConfigEnv(sourceFile);
    if (keys === undefined) return undefined;
    return { keys, lineCount: sourceFile.getLineAndCharacterOfPosition(text.length).line + 1 };
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

/**
 * Collect env keys from the `env` property of a `next.config` file.
 *
 * A file that is nested too deep for the parser gives no keys and never throws,
 * so the graph build goes on. See `readConfigEnvKeys` for the supported forms.
 *
 * @param builder Contract graph builder.
 * @param filePath Absolute path of the config file.
 */
function collectNextConfig(builder: ContractGraphBuilder, filePath: string): void {
  const text = readTextFile(filePath);
  if (text === undefined) return;
  const result = readConfigEnvKeys(text, filePath);
  if (result === undefined) return;
  const fileId = addEnvFileNode(builder, filePath, result.lineCount);
  for (const key of result.keys) {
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
