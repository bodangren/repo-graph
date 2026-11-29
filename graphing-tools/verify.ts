import { Database } from "bun:sqlite";
import { execFileSync } from "child_process";
import { existsSync, readFileSync } from "fs";
import { dirname, isAbsolute, join, relative, resolve } from "path";
import { ts } from "ts-morph";
import { canUseReachTable, readReachDerivations } from "./reach";
import { getMetadata, getProjectRoot } from "./meta";
import { buildFreshnessBlock } from "./impact";
import { toRelativePath } from "./paths";
import { SCHEMA_VERSION } from "./schema";
import {
  ExitCode,
  IMPACT_TRAVERSAL_EDGE_TYPES,
  OutputLimits,
  type VerifyCaller,
  type VerifyChange,
  type VerifyGuardResult,
  type VerifyOutput,
} from "./contract";

/** Exit codes of the verify verb. They reuse the numeric values of `ExitCode`. */
export const VerifyExit = {
  /** Additive change, or breaking change with every caller changed, and all guards pass. */
  pass: ExitCode.Success,
  /** Breaking change with uncovered callers, or a failed guard. */
  fail: ExitCode.NotFound,
  /** Usage error, symbol not found, ambiguous symbol, or stale graph. */
  usage: ExitCode.Ambiguous,
} as const;

/** Numeric exit-code value of the verify verb. */
export type VerifyExitValue = (typeof VerifyExit)[keyof typeof VerifyExit];

/** Public output of one `runVerify` call. */
export interface VerifyResult {
  output: string;
  exitCode: VerifyExitValue;
}

/** Symbol and change description for `runVerify`. */
export interface VerifyInput {
  /** Name or node id of the exported symbol. */
  symbol?: string;
  /** New signature text, for example `(a: number, b?: string) => number`. */
  newSig?: string;
  /** File that disambiguates a symbol name. */
  file?: string;
  /** Files changed together with the symbol. */
  changed?: string[];
  /** Git ref to compare with the working tree. It replaces `newSig` and `changed`. */
  diff?: string;
}

/** Traversal and output options for `runVerify`. */
export interface VerifyOptions {
  projectRoot?: string;
  json?: boolean;
  /** Caller depth. The default is 3. */
  depth?: number;
  /** Guard file. The default is `verify-guards.json` beside the database. */
  guardsPath?: string;
}

/** Default file name of the guard rules, placed beside the graph database. */
export const VERIFY_GUARDS_FILE = "verify-guards.json";

// ── Signature model ────────────────────────────────────────────────────────

interface FnParam {
  name: string;
  optional: boolean;
  rest: boolean;
  type: string;
}

interface FnSig {
  params: FnParam[];
  ret: string;
}

interface MemberInfo {
  text: string;
  optional: boolean;
}

type Snapshot =
  | { kind: "function"; sig: FnSig }
  | { kind: "members"; head: string; interfaceLike: boolean; members: Map<string, MemberInfo> }
  | { kind: "alias"; text: string };

interface Verdict {
  change: VerifyChange;
  reason: string;
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function formatFnSig(sig: FnSig): string {
  const params = sig.params.map((param) => {
    const type = param.type ? `: ${param.type}` : "";
    return `${param.rest ? "..." : ""}${param.name}${param.optional ? "?" : ""}${type}`;
  });
  return `(${params.join(", ")}) => ${sig.ret || "unknown"}`;
}

function fnSigFromNode(node: ts.SignatureDeclarationBase, sf: ts.SourceFile): FnSig {
  return {
    params: node.parameters.map((param) => ({
      name: param.name.getText(sf),
      optional: !!param.questionToken || !!param.initializer,
      rest: !!param.dotDotDotToken,
      type: param.type ? collapse(param.type.getText(sf)) : "",
    })),
    ret: node.type ? collapse(node.type.getText(sf)) : "",
  };
}

function parseSnippet(text: string): ts.SourceFile | undefined {
  const sf = ts.createSourceFile("signature.ts", text, ts.ScriptTarget.Latest, true);
  const diagnostics = (sf as unknown as { parseDiagnostics?: unknown[] }).parseDiagnostics ?? [];
  return diagnostics.length === 0 ? sf : undefined;
}

/**
 * Parse a function signature written as `(a: T) => R`, `(a: T): R`, or a
 * `function name(a: T): R` header.
 *
 * @param text Signature text.
 * @returns The parsed signature, or `undefined` when the text is not a function signature.
 */
export function parseSignature(text: string): FnSig | undefined {
  const sig = text.trim();
  if (!sig) return undefined;
  const asType = parseSnippet(`type __T = ${sig};`);
  const typeStmt = asType?.statements[0];
  if (asType && typeStmt && ts.isTypeAliasDeclaration(typeStmt) && ts.isFunctionTypeNode(typeStmt.type)) {
    return fnSigFromNode(typeStmt.type, asType);
  }
  for (const wrapped of [`declare function __f${sig};`, `declare ${sig};`, `declare function ${sig};`]) {
    const sf = parseSnippet(wrapped);
    const stmt = sf?.statements[0];
    if (sf && stmt && ts.isFunctionDeclaration(stmt)) return fnSigFromNode(stmt, sf);
  }
  return undefined;
}

function unionMembers(type: string): Set<string> {
  const members = new Set<string>();
  let depth = 0;
  let quote = "";
  let current = "";
  for (let i = 0; i < type.length; i++) {
    const ch = type[i];
    if (quote) {
      current += ch;
      if (ch === quote) quote = "";
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      current += ch;
    } else if (ch === "=" && type[i + 1] === ">") {
      current += "=>";
      i++;
    } else if ("([{<".includes(ch)) {
      depth++;
      current += ch;
    } else if (")]}>".includes(ch)) {
      depth--;
      current += ch;
    } else if (ch === "|" && depth === 0) {
      if (collapse(current)) members.add(collapse(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (collapse(current)) members.add(collapse(current));
  return members;
}

/** Whether every member of `narrow` is a member of `wide`, or `wide` accepts any value. */
function isSubtype(narrow: string, wide: string): boolean {
  const wideMembers = unionMembers(wide);
  if (wideMembers.has("any") || wideMembers.has("unknown")) return true;
  for (const member of unionMembers(narrow)) {
    if (!wideMembers.has(member)) return false;
  }
  return true;
}

/**
 * Classify the change between two function signatures with a fixed rule table.
 *
 * Breaking: a removed, reordered, or new required parameter; an optional parameter
 * made required; a parameter type that no longer accepts the old type; a return
 * type that shares no type with the old return type.
 * Additive: every other difference. No difference gives `none`.
 */
function classifyFunction(oldSig: FnSig, newSig: FnSig): Verdict {
  if (formatFnSig(oldSig) === formatFnSig(newSig)) return { change: "none", reason: "The signature is unchanged." };
  if (newSig.params.length < oldSig.params.length) {
    return { change: "breaking", reason: "A parameter was removed." };
  }
  for (let i = 0; i < oldSig.params.length; i++) {
    const before = oldSig.params[i];
    const after = newSig.params[i];
    if (before.name !== after.name && newSig.params.some((param) => param.name === before.name)) {
      return { change: "breaking", reason: `Parameter ${before.name} was reordered.` };
    }
    if (before.rest !== after.rest) {
      return { change: "breaking", reason: `Parameter ${before.name} changed rest form.` };
    }
    if (before.optional && !after.optional) {
      return { change: "breaking", reason: `Parameter ${before.name} became required.` };
    }
    if (before.type && after.type && !isSubtype(before.type, after.type)) {
      return { change: "breaking", reason: `Parameter ${before.name} type no longer accepts the old type.` };
    }
  }
  for (const extra of newSig.params.slice(oldSig.params.length)) {
    if (!extra.optional && !extra.rest) {
      return { change: "breaking", reason: `New parameter ${extra.name} is required.` };
    }
  }
  if (oldSig.ret && newSig.ret && !isSubtype(oldSig.ret, newSig.ret) && !isSubtype(newSig.ret, oldSig.ret)) {
    return { change: "breaking", reason: "The return type changed to an incompatible type." };
  }
  return { change: "additive", reason: "The change keeps every old call valid." };
}

function classifySnapshots(before: Snapshot, after: Snapshot): Verdict {
  if (before.kind === "function" && after.kind === "function") return classifyFunction(before.sig, after.sig);
  if (before.kind === "members" && after.kind === "members") {
    if (before.head !== after.head) return { change: "breaking", reason: "The declaration header changed." };
    for (const [key, info] of before.members) {
      const next = after.members.get(key);
      if (!next || next.text !== info.text) {
        return { change: "breaking", reason: `Member ${key} was removed or changed.` };
      }
    }
    let added = false;
    for (const [key, info] of after.members) {
      if (before.members.has(key)) continue;
      added = true;
      if (after.interfaceLike && !info.optional) {
        return { change: "breaking", reason: `New member ${key} is required.` };
      }
    }
    return added
      ? { change: "additive", reason: "Members were added." }
      : { change: "none", reason: "The declaration is unchanged." };
  }
  if (before.kind === "alias" && after.kind === "alias") {
    if (before.text === after.text) return { change: "none", reason: "The declaration is unchanged." };
    if (isSubtype(before.text, after.text)) return { change: "additive", reason: "The type was widened." };
    return { change: "breaking", reason: "The type changed." };
  }
  return { change: "breaking", reason: "The declaration kind changed." };
}

// ── Declaration extraction from source text ────────────────────────────────

function isExportedStatement(stmt: ts.Statement, exportedLocals: Set<string>, localName: string): boolean {
  const flags = ts.getCombinedModifierFlags(stmt as unknown as ts.Declaration);
  return (flags & ts.ModifierFlags.Export) !== 0 || exportedLocals.has(localName);
}

function memberHeader(member: ts.Node, sf: ts.SourceFile): string {
  const start = member.getStart(sf);
  let end = member.getEnd();
  const body = (member as { body?: ts.Node }).body;
  const initializer = (member as { initializer?: ts.Node }).initializer;
  if (body) end = body.getStart(sf);
  else if (initializer) end = initializer.getStart(sf);
  return collapse(sf.text.slice(start, end)).replace(/\s*=$/, "").replace(/;$/, "");
}

function collectMembers(
  members: ts.NodeArray<ts.ClassElement> | ts.NodeArray<ts.TypeElement>,
  sf: ts.SourceFile
): Map<string, MemberInfo> {
  const result = new Map<string, MemberInfo>();
  for (const member of members) {
    const flags = ts.getCombinedModifierFlags(member as unknown as ts.Declaration);
    if (flags & ts.ModifierFlags.Private) continue;
    const name = (member as { name?: ts.Node }).name?.getText(sf);
    if (name?.startsWith("#")) continue;
    let key = `${flags & ts.ModifierFlags.Static ? "static " : ""}${name ?? ts.SyntaxKind[member.kind]}`;
    for (let n = 2; result.has(key); n++) key = `${key}#${n}`;
    result.set(key, { text: memberHeader(member, sf), optional: !!(member as { questionToken?: unknown }).questionToken });
  }
  return result;
}

/**
 * Read the snapshot of one exported declaration from source text.
 *
 * @param source Source file text.
 * @param name Declaration name.
 * @returns The snapshot, or `undefined` when the file does not export the name.
 */
export function extractExport(source: string, name: string): Snapshot | undefined {
  const sf = ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true);
  const exportedLocals = new Set<string>();
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const element of stmt.exportClause.elements) exportedLocals.add((element.propertyName ?? element.name).text);
    }
  }
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name && isExportedStatement(stmt, exportedLocals, name)) {
      return { kind: "function", sig: fnSigFromNode(stmt, sf) };
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== name) continue;
        if (!isExportedStatement(stmt, exportedLocals, name)) continue;
        const init = decl.initializer;
        if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          return { kind: "function", sig: fnSigFromNode(init, sf) };
        }
        return { kind: "alias", text: collapse(decl.type ? decl.type.getText(sf) : (init?.getText(sf) ?? "")) };
      }
    }
    if ((ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) && stmt.name?.text === name) {
      if (!isExportedStatement(stmt, exportedLocals, name)) continue;
      return {
        kind: "members",
        head: collapse(sf.text.slice(stmt.getStart(sf), stmt.members.pos - 1)),
        interfaceLike: ts.isInterfaceDeclaration(stmt),
        members: collectMembers(stmt.members, sf),
      };
    }
    if ((ts.isTypeAliasDeclaration(stmt) || ts.isEnumDeclaration(stmt)) && stmt.name.text === name) {
      if (!isExportedStatement(stmt, exportedLocals, name)) continue;
      const text = ts.isTypeAliasDeclaration(stmt) ? stmt.type.getText(sf) : stmt.getText(sf);
      return { kind: "alias", text: collapse(text) };
    }
  }
  return undefined;
}

function snapshotFromText(text: string): Snapshot {
  const sig = parseSignature(text);
  return sig ? { kind: "function", sig } : { kind: "alias", text: collapse(text) };
}

// ── Graph reads ────────────────────────────────────────────────────────────

interface SymbolNode {
  id: string;
  type: string;
  name: string;
  filePath: string;
  lineStart: number | null;
  lineEnd: number | null;
}

const SYMBOL_TYPES = ["function", "class", "interface", "type_alias", "variable"];

function hasColumn(db: Database, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return columns.some((entry) => entry.name === column);
}

function findSymbols(db: Database, symbol: string, file: string | undefined, projectRoot: string | undefined): SymbolNode[] {
  const placeholders = SYMBOL_TYPES.map(() => "?").join(",");
  const rows = db
    .prepare(
      `SELECT id, type, name, file_path AS filePath, line_start AS lineStart, line_end AS lineEnd
       FROM nodes
       WHERE (name = ? OR id = ?) AND type IN (${placeholders}) AND file_path <> ''
       ORDER BY file_path, id`
    )
    .all(symbol, symbol, ...SYMBOL_TYPES) as SymbolNode[];
  if (!file) return rows;
  const absolute = isAbsolute(file) ? file : resolve(projectRoot ?? ".", file);
  const suffix = `/${file.replace(/^\.\//, "")}`;
  return rows.filter((row) => row.filePath === absolute || row.filePath.endsWith(suffix));
}

function readCallers(db: Database, root: SymbolNode, depth: number): Array<{ id: string; depth: number }> {
  if (canUseReachTable(db, depth)) {
    const rows = readReachDerivations(db, [root.id], depth);
    return rows.filter((row) => row.source !== root.id).map((row) => ({ id: row.source, depth: row.depth }));
  }
  const typePlaceholders = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  const seen = new Set<string>([root.id]);
  const found: Array<{ id: string; depth: number }> = [];
  let frontier = [root.id];
  for (let hop = 1; hop <= depth && frontier.length > 0; hop++) {
    const next: string[] = [];
    for (let offset = 0; offset < frontier.length; offset += 500) {
      const chunk = frontier.slice(offset, offset + 500);
      const rows = db
        .prepare(
          `SELECT DISTINCT source FROM edges
           WHERE target IN (${chunk.map(() => "?").join(",")}) AND type IN (${typePlaceholders})
           ORDER BY source`
        )
        .all(...chunk, ...IMPACT_TRAVERSAL_EDGE_TYPES) as Array<{ source: string }>;
      for (const row of rows) {
        if (seen.has(row.source)) continue;
        seen.add(row.source);
        next.push(row.source);
        found.push({ id: row.source, depth: hop });
      }
    }
    frontier = next;
  }
  return found;
}

function describeCallers(
  db: Database,
  rows: Array<{ id: string; depth: number }>,
  projectRoot: string | undefined
): Array<VerifyCaller & { absoluteFile: string }> {
  const ids = [...new Set(rows.map((row) => row.id))];
  const byId = new Map<string, { name: string; filePath: string }>();
  for (let offset = 0; offset < ids.length; offset += 500) {
    const chunk = ids.slice(offset, offset + 500);
    const found = db
      .prepare(`SELECT id, name, file_path AS filePath FROM nodes WHERE id IN (${chunk.map(() => "?").join(",")})`)
      .all(...chunk) as Array<{ id: string; name: string; filePath: string }>;
    for (const row of found) byId.set(row.id, row);
  }
  const callers: Array<VerifyCaller & { absoluteFile: string }> = [];
  for (const row of rows) {
    const node = byId.get(row.id);
    if (!node || node.filePath === "") continue;
    callers.push({
      file: projectRoot ? toRelativePath(node.filePath, projectRoot) : node.filePath,
      symbol: node.name,
      depth: row.depth,
      absoluteFile: node.filePath,
    });
  }
  return callers.sort((a, b) =>
    a.depth - b.depth || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) || (a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0)
  );
}

// ── Guard rules ────────────────────────────────────────────────────────────

interface GuardRule {
  id: string;
  kind: "co-change" | "boundary";
  when: string[];
  targets: string[];
}

function asPatternList(value: unknown): string[] | undefined {
  if (typeof value === "string") return [value];
  if (Array.isArray(value) && value.length > 0 && value.every((item) => typeof item === "string")) return value as string[];
  return undefined;
}

function loadGuardRules(path: string, required: boolean): GuardRule[] | string {
  if (!existsSync(path)) return required ? `Guard file not found: ${path}.` : [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return `Guard file is not valid JSON: ${path}.`;
  }
  const list = (parsed as { rules?: unknown } | null)?.rules;
  if (!Array.isArray(list)) return `Guard file needs a rules array: ${path}.`;
  const rules: GuardRule[] = [];
  for (const entry of list as Array<Record<string, unknown>>) {
    const id = typeof entry?.id === "string" ? entry.id : undefined;
    const when = asPatternList(entry?.when);
    if (!id || !when) return "Each guard rule needs a text id and a when pattern.";
    if (entry.kind === "co-change") {
      const require = asPatternList(entry.require);
      if (!require) return `Guard rule ${id} needs a require pattern.`;
      rules.push({ id, kind: "co-change", when, targets: require });
    } else if (entry.kind === "boundary") {
      const deny = asPatternList(entry.deny);
      if (!deny) return `Guard rule ${id} needs a deny pattern.`;
      rules.push({ id, kind: "boundary", when, targets: deny });
    } else {
      return `Guard rule ${id} has an unknown kind.`;
    }
  }
  return rules;
}

function globToRegexSource(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "*" && pattern[i + 1] === "*") {
      out += ".*";
      i++;
    } else if (ch === "*") {
      out += "[^/]*";
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return out;
}

/**
 * Build a file matcher for guard patterns. A path inside the project root is
 * matched as a project-relative path. A path outside the root is matched at
 * any directory boundary.
 */
function makeMatcher(patterns: string[], projectRoot: string | undefined): (absolutePath: string) => boolean {
  const compiled = patterns.map((pattern) => {
    const source = globToRegexSource(pattern.replace(/^\.\//, ""));
    return { inside: new RegExp(`^${source}$`), outside: new RegExp(`(^|/)${source}$`) };
  });
  return (absolutePath) => {
    const inside = projectRoot ? relative(projectRoot, absolutePath) : undefined;
    const isInside = inside !== undefined && !inside.startsWith("..") && !isAbsolute(inside);
    return compiled.some((entry) => (isInside ? entry.inside.test(inside) : entry.outside.test(absolutePath)));
  };
}

function hasBoundaryEdge(db: Database, from: string[], to: Set<string>): boolean {
  const typePlaceholders = IMPACT_TRAVERSAL_EDGE_TYPES.map(() => "?").join(",");
  for (let offset = 0; offset < from.length; offset += 500) {
    const chunk = from.slice(offset, offset + 500);
    const rows = db
      .prepare(
        `SELECT DISTINCT nt.file_path AS filePath
         FROM edges e
         JOIN nodes ns ON ns.id = e.source
         JOIN nodes nt ON nt.id = e.target
         WHERE ns.file_path IN (${chunk.map(() => "?").join(",")})
           AND nt.file_path <> ns.file_path
           AND e.type IN (${typePlaceholders})`
      )
      .all(...chunk, ...IMPACT_TRAVERSAL_EDGE_TYPES) as Array<{ filePath: string }>;
    if (rows.some((row) => to.has(row.filePath))) return true;
  }
  return false;
}

function evaluateGuards(
  db: Database,
  rules: GuardRule[],
  changed: string[],
  projectRoot: string | undefined
): Array<VerifyGuardResult & { detail: string }> {
  return rules.map((rule) => {
    const whenFiles = changed.filter(makeMatcher(rule.when, projectRoot));
    const targetMatch = makeMatcher(rule.targets, projectRoot);
    if (rule.kind === "co-change") {
      const pass = whenFiles.length === 0 || changed.some(targetMatch);
      return { id: rule.id, kind: rule.kind, pass, detail: pass ? "A required file changed or no file matched." : "A required file did not change." };
    }
    const denied = new Set(changed.filter(targetMatch));
    const violated = whenFiles.length > 0 && denied.size > 0 && hasBoundaryEdge(db, whenFiles, denied);
    return { id: rule.id, kind: rule.kind, pass: !violated, detail: violated ? "A changed file has a denied edge." : "No denied edge exists." };
  });
}

// ── Git helpers ────────────────────────────────────────────────────────────

function runGit(args: string[], cwd: string): string | undefined {
  try {
    return execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

// ── Output ─────────────────────────────────────────────────────────────────

function fail(options: VerifyOptions, message: string, extra: Record<string, unknown> = {}): VerifyResult {
  const output = options.json ? JSON.stringify({ error: message, ...extra }) : message;
  return { output, exitCode: VerifyExit.usage };
}

function formatText(
  out: VerifyOutput,
  reason: string,
  guardDetails: string[]
): string {
  const lines: string[] = [];
  lines.push(`Verify: ${out.symbol}  ${out.file}`);
  lines.push(`Change: ${out.change}${reason ? ` — ${reason}` : ""}`);
  lines.push("");
  lines.push(`Callers (${out.callers.length}):`);
  for (const caller of out.callers) lines.push(`  depth ${caller.depth}  ${caller.symbol}  ${caller.file}`);
  if (out.callers.length === 0) lines.push("  (none)");
  lines.push("");
  lines.push(`Uncovered callers (${out.uncovered.length}):`);
  for (const caller of out.uncovered) lines.push(`  depth ${caller.depth}  ${caller.symbol}  ${caller.file}`);
  if (out.uncovered.length === 0) lines.push("  (none)");
  lines.push("");
  lines.push(`Guards (${out.guards.length}):`);
  out.guards.forEach((guard, index) => {
    lines.push(`  ${guard.id}  ${guard.kind}  ${guard.pass ? "pass" : "fail"}  ${guardDetails[index]}`);
  });
  if (out.guards.length === 0) lines.push("  (none)");
  if (out.freshness.stale.length > 0) {
    lines.push("");
    lines.push("Stale files (re-scan recommended):");
    for (const file of out.freshness.stale) lines.push(`  ${file}`);
  }
  lines.push("");
  lines.push(`Verdict: ${out.verdict}`);
  return lines.join("\n");
}

/**
 * Run the `verify` verb for one exported symbol.
 *
 * The verb resolves the symbol, lists its callers from the reach table (or the
 * edges when the table is not valid), classifies the signature change, reports
 * callers in files that did not change, evaluates the guard rules, and returns
 * a pass or fail verdict. It never writes to the database.
 *
 * @param db Graph database. A read-only handle is enough.
 * @param args Symbol, new signature or git ref, and changed files.
 * @param options Project root, output, depth, and guard-file options.
 * @returns Text or JSON output with exit code 0 (pass), 1 (fail), or 2 (usage error, unknown or ambiguous symbol, stale graph).
 */
export function runVerify(db: Database, args: VerifyInput, options: VerifyOptions = {}): VerifyResult {
  if (!args.symbol) return fail(options, "A symbol name is required.");
  const depth = options.depth ?? OutputLimits.traversalDepth;
  if (!Number.isInteger(depth) || depth < 1) return fail(options, "The depth must be a whole number of 1 or more.");
  const projectRoot = options.projectRoot ?? getProjectRoot(db);

  const metadata = getMetadata(db);
  if (metadata?.schemaVersion !== undefined && metadata.schemaVersion !== SCHEMA_VERSION) {
    return fail(options, `The graph schema version is ${metadata.schemaVersion}. Run repo-graph scan again.`);
  }

  const toAbsolute = (path: string): string => (isAbsolute(path) ? path : resolve(projectRoot ?? ".", path));
  let changedFiles = (args.changed ?? []).map(toAbsolute);
  const diffMode = args.diff !== undefined;
  if (diffMode) {
    if (args.diff!.startsWith("-")) return fail(options, "The git ref is not valid.");
    if (!projectRoot) return fail(options, "The project root is unknown. Cannot run git diff.");
    const names = runGit(["diff", "--name-only", "--relative", args.diff!, "--"], projectRoot);
    if (names === undefined) return fail(options, `Git diff failed for ref ${args.diff}.`);
    changedFiles = names.split("\n").map((line) => line.trim()).filter(Boolean).map(toAbsolute);
  }

  // Resolve the symbol.
  const matches = findSymbols(db, args.symbol, args.file, projectRoot);
  let root: SymbolNode | undefined = matches.length === 1 ? matches[0] : undefined;
  if (matches.length > 1) {
    const candidates = matches.map((node) => ({
      id: node.id,
      symbol: node.name,
      type: node.type,
      file: projectRoot ? toRelativePath(node.filePath, projectRoot) : node.filePath,
    }));
    const text = [
      "The symbol name is ambiguous. Use --file to choose one:",
      ...candidates.map((candidate) => `  ${candidate.type}  ${candidate.id}`),
    ].join("\n");
    return options.json
      ? { output: JSON.stringify({ error: "The symbol name is ambiguous.", candidates }), exitCode: VerifyExit.usage }
      : { output: text, exitCode: VerifyExit.usage };
  }

  // A new export has no graph node yet. In diff mode, find it in the changed files.
  let newExportFile: string | undefined;
  if (!root && diffMode) {
    for (const file of changedFiles) {
      if (!/\.[cm]?[jt]sx?$/.test(file) || !existsSync(file)) continue;
      if (extractExport(readFileSync(file, "utf8"), args.symbol)) {
        newExportFile = file;
        break;
      }
    }
  }
  if (!root && !newExportFile) return fail(options, `Symbol not found: ${args.symbol}.`);
  const symbolFile = root?.filePath ?? newExportFile!;
  const symbolName = root?.name ?? args.symbol;

  // Classify the change.
  let change: VerifyChange = "none";
  let reason = "";
  if (diffMode) {
    const rel = relative(projectRoot!, symbolFile);
    const oldText = runGit(["show", `${args.diff}:./${rel.split("\\").join("/")}`], projectRoot!);
    const newText = existsSync(symbolFile) ? readFileSync(symbolFile, "utf8") : undefined;
    const before = oldText === undefined ? undefined : extractExport(oldText, symbolName);
    const after = newText === undefined ? undefined : extractExport(newText, symbolName);
    if (!before && !after) return fail(options, `The symbol ${symbolName} is not exported in either revision.`);
    if (!before) {
      change = "additive";
      reason = "A new export was added.";
    } else if (!after) {
      change = "breaking";
      reason = "The export was removed or renamed.";
    } else {
      ({ change, reason } = classifySnapshots(before, after));
    }
  } else if (args.newSig !== undefined) {
    let before: Snapshot | undefined;
    const stored = hasColumn(db, "nodes", "signature")
      ? (db.prepare("SELECT signature FROM nodes WHERE id = ?").get(root!.id) as { signature: string | null } | undefined)?.signature
      : undefined;
    if (stored) {
      before = snapshotFromText(stored);
    } else if (existsSync(root!.filePath)) {
      before = extractExport(readFileSync(root!.filePath, "utf8"), root!.name);
    }
    if (!before) return fail(options, "The old signature is not available. Use --diff or scan again.");
    const next = snapshotFromText(args.newSig);
    if (before.kind === "function" && next.kind !== "function") return fail(options, "The new signature is not a function signature.");
    ({ change, reason } = classifySnapshots(before, next));
  }

  // Callers and uncovered callers.
  const callers = root ? describeCallers(db, readCallers(db, root, depth), projectRoot) : [];
  const changedSet = new Set(changedFiles);
  const uncovered = callers.filter((caller) => !changedSet.has(caller.absoluteFile));

  // Guards.
  const guardsPath = options.guardsPath ?? (db.filename && db.filename !== ":memory:" ? join(dirname(db.filename), VERIFY_GUARDS_FILE) : undefined);
  let guards: Array<VerifyGuardResult & { detail: string }> = [];
  if (guardsPath) {
    const rules = loadGuardRules(guardsPath, options.guardsPath !== undefined);
    if (typeof rules === "string") return fail(options, rules);
    guards = evaluateGuards(db, rules, changedFiles, projectRoot);
  }

  const verdict = (change === "breaking" && uncovered.length > 0) || guards.some((guard) => !guard.pass) ? "fail" : "pass";
  const strip = ({ absoluteFile: _absoluteFile, ...caller }: VerifyCaller & { absoluteFile: string }): VerifyCaller => caller;
  const out: VerifyOutput = {
    symbol: symbolName,
    file: projectRoot ? toRelativePath(symbolFile, projectRoot) : symbolFile,
    change,
    callers: callers.map(strip),
    uncovered: uncovered.map(strip),
    guards: guards.map(({ id, kind, pass }) => ({ id, kind, pass })),
    verdict,
    freshness: buildFreshnessBlock(db, projectRoot),
  };
  const exitCode = verdict === "pass" ? VerifyExit.pass : VerifyExit.fail;
  return {
    output: options.json ? JSON.stringify(out) : formatText(out, reason, guards.map((guard) => guard.detail)),
    exitCode,
  };
}
