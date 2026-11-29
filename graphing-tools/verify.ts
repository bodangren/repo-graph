import { Database } from "bun:sqlite";
import { execFileSync } from "child_process";
import { existsSync, readFileSync, realpathSync } from "fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "path";
import { ts } from "ts-morph";
import { canUseReachTable, readReachDerivations } from "./reach";
import { getMetadata, getProjectRoot, getStaleFiles } from "./meta";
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
  /** Breaking class, interface, or type-alias change with no consumer edges in the graph: coverage is unknown. */
  unknown: ExitCode.Ambiguous,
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
//
// The classifier works on text. It reports `none` or `additive` only when it can
// show that every old use stays valid. Everything else is `breaking`. A
// TypeScript-compiler assignability check is the full fix (see tech-debt.md).

interface FnParam {
  name: string;
  /** The name is a destructuring pattern. Callers do not see the pattern text. */
  pattern: boolean;
  optional: boolean;
  rest: boolean;
  type: string;
  /** Normalized default value, or an empty string. */
  init: string;
}

interface FnSig {
  /** Normalized generic parameter list, constraints included. */
  typeParams: string;
  params: FnParam[];
  ret: string;
}

interface MemberInfo {
  text: string;
  optional: boolean;
}

type Snapshot =
  | { kind: "function"; sigs: FnSig[]; bodyText: string }
  | { kind: "members"; head: string; interfaceLike: boolean; members: Map<string, MemberInfo> }
  | { kind: "alias"; decl: "type" | "enum" | "const" | "text"; text: string; literal?: Map<string, MemberInfo> };

interface Verdict {
  change: VerifyChange;
  reason: string;
}

/**
 * Normalize declaration text: drop comments and collapse whitespace outside
 * string and template literals. The text inside a literal stays exact.
 */
function normalizeText(text: string): string {
  let out = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      out += ch;
      if (ch === "\\") {
        out += text[i + 1] ?? "";
        i++;
      } else if (ch === quote) {
        quote = "";
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
      out += ch;
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      if (!out.endsWith(" ")) out += " ";
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? text.length : end + 1;
      if (!out.endsWith(" ")) out += " ";
    } else if (/\s/.test(ch)) {
      if (!out.endsWith(" ")) out += " ";
    } else {
      out += ch;
    }
  }
  return out.trim();
}

function fnSigFromNode(node: ts.SignatureDeclarationBase, sf: ts.SourceFile): FnSig {
  return {
    typeParams: node.typeParameters ? normalizeText(node.typeParameters.map((param) => param.getText(sf)).join(", ")) : "",
    params: node.parameters.map((param) => ({
      name: normalizeText(param.name.getText(sf)),
      pattern: !ts.isIdentifier(param.name),
      optional: !!param.questionToken || !!param.initializer,
      rest: !!param.dotDotDotToken,
      type: param.type ? normalizeText(param.type.getText(sf)) : "",
      init: param.initializer ? normalizeText(param.initializer.getText(sf)) : "",
    })),
    ret: node.type ? normalizeText(node.type.getText(sf)) : "",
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
      if (normalizeText(current)) members.add(normalizeText(current));
      current = "";
    } else {
      current += ch;
    }
  }
  if (normalizeText(current)) members.add(normalizeText(current));
  return members;
}

/**
 * Whether every member of `narrow` is a member of `wide`, or `wide` accepts any
 * value. Types with conditional or `infer` forms are never proven.
 */
function isWidening(narrow: string, wide: string): boolean {
  if (/\b(extends|infer)\b/.test(narrow) || /\b(extends|infer)\b/.test(wide)) return false;
  const wideMembers = unionMembers(wide);
  if (wideMembers.has("any") || wideMembers.has("unknown")) return true;
  for (const member of unionMembers(narrow)) {
    if (!wideMembers.has(member)) return false;
  }
  return true;
}

function literalMembersOfType(typeText: string): Map<string, MemberInfo> | undefined {
  const sf = parseSnippet(`type __T = ${typeText};`);
  const stmt = sf?.statements[0];
  if (sf && stmt && ts.isTypeAliasDeclaration(stmt) && ts.isTypeLiteralNode(stmt.type)) {
    return collectMembers(stmt.type.members, sf);
  }
  return undefined;
}

/** Whether `next` keeps every old member unchanged and adds only optional members. */
function addsOnlyOptionalMembers(before: Map<string, MemberInfo>, next: Map<string, MemberInfo>): boolean {
  for (const [key, info] of before) {
    if (next.get(key)?.text !== info.text) return false;
  }
  for (const [key, info] of next) {
    if (!before.has(key) && !info.optional) return false;
  }
  return true;
}

/** Whether both texts are object type literals and `next` adds only optional properties. */
function literalGainsOptional(before: string, next: string): boolean {
  const a = literalMembersOfType(before);
  const b = literalMembersOfType(next);
  return !!a && !!b && addsOnlyOptionalMembers(a, b);
}

/** A parameter or return type that keeps old values valid in the stated direction. */
function typeCompatible(narrow: string, wide: string): boolean {
  return narrow === wide || isWidening(narrow, wide) || literalGainsOptional(narrow, wide);
}

function classifyParamPair(before: FnParam, after: FnParam): string | undefined {
  if (before.rest !== after.rest) return `Parameter ${before.name} changed rest form.`;
  if (before.pattern !== after.pattern || (!before.pattern && before.name !== after.name)) {
    return `Parameter ${before.name} was renamed, reordered, or changed form.`;
  }
  if (before.optional && !after.optional) return `Parameter ${before.name} became required.`;
  if (before.type !== after.type) {
    if (!before.type || !after.type) return `Parameter ${before.name} type is inferred and changed.`;
    // A parameter may accept more: the old type must be valid in the new type.
    if (!typeCompatible(before.type, after.type)) return `Parameter ${before.name} type no longer accepts the old type.`;
  } else if (!before.type && before.init !== after.init) {
    return `Parameter ${before.name} type is inferred from a changed default value.`;
  }
  return undefined;
}

function sigsEqual(a: FnSig[], b: FnSig[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function classifyOneSig(before: FnSig, after: FnSig): Verdict {
  if (before.typeParams !== after.typeParams) return { change: "breaking", reason: "The generic parameters changed." };
  if (!before.ret || !after.ret) {
    return { change: "breaking", reason: "The return type is inferred. Add a return annotation to prove compatibility." };
  }
  if (before.ret !== after.ret && !typeCompatible(after.ret, before.ret)) {
    // A caller may assign the result to the old type, so the new return type must fit the old one.
    return { change: "breaking", reason: "The return type is not assignable to the old return type." };
  }
  if (after.params.length < before.params.length) return { change: "breaking", reason: "A parameter was removed." };
  for (let i = 0; i < before.params.length; i++) {
    const problem = classifyParamPair(before.params[i], after.params[i]);
    if (problem) return { change: "breaking", reason: problem };
  }
  for (const extra of after.params.slice(before.params.length)) {
    if (!extra.optional && !extra.rest) return { change: "breaking", reason: `New parameter ${extra.name} is required.` };
  }
  return { change: "additive", reason: "Every old call stays valid." };
}

function classifyFunction(before: Extract<Snapshot, { kind: "function" }>, after: Extract<Snapshot, { kind: "function" }>): Verdict {
  if (sigsEqual(before.sigs, after.sigs)) {
    if (before.sigs.every((sig) => sig.ret) || before.bodyText === after.bodyText) {
      return { change: "none", reason: "The signature is unchanged." };
    }
    return { change: "breaking", reason: "The return type is inferred and the body changed." };
  }
  if (before.sigs.length !== 1 || after.sigs.length !== 1) {
    return { change: "breaking", reason: "The overload set changed." };
  }
  return classifyOneSig(before.sigs[0], after.sigs[0]);
}

function classifySnapshots(before: Snapshot, after: Snapshot): Verdict {
  if (before.kind === "function" && after.kind === "function") return classifyFunction(before, after);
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
      if (!after.interfaceLike) return { change: "breaking", reason: `A class gained member ${key}.` };
      if (!info.optional) return { change: "breaking", reason: `New member ${key} is required.` };
    }
    return added
      ? { change: "additive", reason: "Optional members were added." }
      : { change: "none", reason: "The declaration is unchanged." };
  }
  if (before.kind === "alias" && after.kind === "alias") {
    const sameKind = before.decl === after.decl || before.decl === "text" || after.decl === "text";
    if (sameKind && before.text === after.text) return { change: "none", reason: "The declaration is unchanged." };
    if (sameKind && before.literal && after.literal && addsOnlyOptionalMembers(before.literal, after.literal)) {
      return { change: "additive", reason: "Optional properties were added." };
    }
    return { change: "breaking", reason: "The type changed." };
  }
  return { change: "breaking", reason: "The declaration kind changed." };
}

// ── Declaration extraction from source text ────────────────────────────────

function isExportedStatement(stmt: ts.Statement, exportedLocals: Set<string>, localName: string): boolean {
  const flags = ts.getCombinedModifierFlags(stmt as unknown as ts.Declaration);
  return (flags & ts.ModifierFlags.Export) !== 0 || exportedLocals.has(localName);
}

function memberText(member: ts.Node, sf: ts.SourceFile): string {
  const start = member.getStart(sf);
  let end = member.getEnd();
  const body = (member as { body?: ts.Node }).body;
  const initializer = (member as { initializer?: ts.Node }).initializer;
  // A member without a type annotation has an inferred type, so its body counts.
  const inferred =
    (ts.isPropertyDeclaration(member) || ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member)) && !member.type;
  if (!inferred) {
    if (body) end = body.getStart(sf);
    else if (initializer) end = initializer.getStart(sf);
  }
  return normalizeText(sf.text.slice(start, end)).replace(/\s*=$/, "").replace(/[;,]$/, "");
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
    result.set(key, { text: memberText(member, sf), optional: !!(member as { questionToken?: unknown }).questionToken });
  }
  return result;
}

function functionSnapshot(decls: ts.FunctionDeclaration[], sf: ts.SourceFile): Snapshot {
  const overloads = decls.filter((decl) => !decl.body);
  const impl = decls.find((decl) => decl.body);
  return {
    kind: "function",
    sigs: (overloads.length > 0 ? overloads : decls).map((decl) => fnSigFromNode(decl, sf)),
    bodyText: impl?.body ? normalizeText(impl.body.getText(sf)) : "",
  };
}

function snapshotFromFile(sf: ts.SourceFile, name: string, requireExport: boolean): Snapshot | undefined {
  const exportedLocals = new Set<string>();
  for (const stmt of sf.statements) {
    if (ts.isExportDeclaration(stmt) && !stmt.moduleSpecifier && stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
      for (const element of stmt.exportClause.elements) exportedLocals.add((element.propertyName ?? element.name).text);
    }
  }
  const visible = (stmt: ts.Statement): boolean => !requireExport || isExportedStatement(stmt, exportedLocals, name);
  const functions: ts.FunctionDeclaration[] = [];
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name?.text === name && visible(stmt)) {
      functions.push(stmt);
      continue;
    }
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || decl.name.text !== name || !visible(stmt)) continue;
        const init = decl.initializer;
        if (decl.type && ts.isFunctionTypeNode(decl.type)) {
          return { kind: "function", sigs: [fnSigFromNode(decl.type, sf)], bodyText: "" };
        }
        if (!decl.type && init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) {
          return { kind: "function", sigs: [fnSigFromNode(init, sf)], bodyText: normalizeText(init.body.getText(sf)) };
        }
        return { kind: "alias", decl: "const", text: normalizeText(decl.type ? decl.type.getText(sf) : (init?.getText(sf) ?? "")) };
      }
    }
    if ((ts.isClassDeclaration(stmt) || ts.isInterfaceDeclaration(stmt)) && stmt.name?.text === name && visible(stmt)) {
      const abstract = (ts.getCombinedModifierFlags(stmt as unknown as ts.Declaration) & ts.ModifierFlags.Abstract) !== 0;
      const keyword = ts.isClassDeclaration(stmt) ? "class" : "interface";
      return {
        kind: "members",
        head: `${abstract ? "abstract " : ""}${keyword} ${normalizeText(sf.text.slice(stmt.name.getStart(sf), stmt.members.pos - 1))}`,
        interfaceLike: ts.isInterfaceDeclaration(stmt),
        members: collectMembers(stmt.members, sf),
      };
    }
    if (ts.isTypeAliasDeclaration(stmt) && stmt.name.text === name && visible(stmt)) {
      const generics = stmt.typeParameters ? `<${normalizeText(stmt.typeParameters.map((param) => param.getText(sf)).join(", "))}> ` : "";
      const typeText = normalizeText(stmt.type.getText(sf));
      return {
        kind: "alias",
        decl: "type",
        text: `${generics}${typeText}`,
        literal: ts.isTypeLiteralNode(stmt.type) && !generics ? collectMembers(stmt.type.members, sf) : undefined,
      };
    }
    if (ts.isEnumDeclaration(stmt) && stmt.name.text === name && visible(stmt)) {
      const isConst = (ts.getCombinedModifierFlags(stmt as unknown as ts.Declaration) & ts.ModifierFlags.Const) !== 0;
      return {
        kind: "alias",
        decl: "enum",
        text: normalizeText(`${isConst ? "const " : ""}enum { ${stmt.members.map((member) => member.getText(sf)).join(", ")} }`),
      };
    }
  }
  return functions.length > 0 ? functionSnapshot(functions, sf) : undefined;
}

/**
 * Read the snapshot of one exported declaration from source text.
 *
 * @param source Source file text.
 * @param name Declaration name.
 * @returns The snapshot, or `undefined` when the file does not export the name.
 */
export function extractExport(source: string, name: string): Snapshot | undefined {
  return snapshotFromFile(ts.createSourceFile("source.ts", source, ts.ScriptTarget.Latest, true), name, true);
}

/**
 * Read a proposed declaration. The text is a function signature, a full
 * declaration (export keyword optional), or a bare type.
 */
function snapshotFromText(text: string, name: string): Snapshot {
  const sig = parseSignature(text);
  if (sig) return { kind: "function", sigs: [sig], bodyText: "" };
  const sf = parseSnippet(text);
  const declared = sf ? snapshotFromFile(sf, name, false) : undefined;
  if (declared) return declared;
  return { kind: "alias", decl: "text", text: normalizeText(text), literal: literalMembersOfType(text) };
}

// ── Graph reads ────────────────────────────────────────────────────────────

interface SymbolNode {
  id: string;
  type: string;
  name: string;
  filePath: string;
  lineStart: number | null;
  lineEnd: number | null;
  tags?: string | null;
}

const SYMBOL_TYPES = ["function", "class", "interface", "type_alias", "variable"];

function hasColumn(db: Database, table: string, column: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
  return columns.some((entry) => entry.name === column);
}

function findSymbols(db: Database, symbol: string): SymbolNode[] {
  const placeholders = SYMBOL_TYPES.map(() => "?").join(",");
  return db
    .prepare(
      `SELECT id, type, name, file_path AS filePath, line_start AS lineStart, line_end AS lineEnd, tags
       FROM nodes
       WHERE (name = ? OR id = ?) AND type IN (${placeholders}) AND file_path <> ''
       ORDER BY file_path, id`
    )
    .all(symbol, symbol, ...SYMBOL_TYPES) as SymbolNode[];
}

/** Edge types that make a class or interface depend on the declaration it implements or extends. */
const INHERITANCE_EDGE_TYPES = ["implements", "extends"] as const;

/**
 * Node types whose consumers are type users. The scanner records `implements`
 * and `extends` edges for them but no type-use edges, so an empty caller list
 * cannot prove that no consumer exists.
 */
const TYPE_CONSUMER_NODE_TYPES: ReadonlySet<string> = new Set(["class", "interface", "type_alias"]);

/** Message of the `unknown` verdict: the graph holds no type-use edges for the declaration. */
const TYPE_CONSUMERS_UNKNOWN_MESSAGE =
  "type consumers are not in the graph: coverage unknown. Check the type consumers with the compiler (tsc --noEmit)";

/**
 * Read the direct implementors and extenders of a declaration. A real scan points
 * these edges at a placeholder node `<type>:*:<name>` when the heritage clause
 * resolves to an import, so both targets count. The reach table does not hold
 * these edges, so both reads use this query and keep the same answer.
 */
function readInheritors(db: Database, root: SymbolNode): string[] {
  const rows = db
    .prepare(
      `SELECT DISTINCT source FROM edges
       WHERE target IN (?, ?) AND type IN (${INHERITANCE_EDGE_TYPES.map(() => "?").join(",")})
       ORDER BY source`
    )
    .all(root.id, `${root.type}:*:${root.name}`, ...INHERITANCE_EDGE_TYPES) as Array<{ source: string }>;
  return rows.map((row) => row.source).filter((source) => source !== root.id);
}

function readCallers(db: Database, root: SymbolNode, depth: number): Array<{ id: string; depth: number }> {
  const byId = new Map<string, number>();
  for (const row of readTraversalCallers(db, root, depth)) {
    byId.set(row.id, Math.min(row.depth, byId.get(row.id) ?? row.depth));
  }
  for (const id of readInheritors(db, root)) byId.set(id, 1);
  return [...byId].map(([id, hop]) => ({ id, depth: hop }));
}

function readTraversalCallers(db: Database, root: SymbolNode, depth: number): Array<{ id: string; depth: number }> {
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

/**
 * Resolve a user-supplied git ref to one commit sha. The ref must be one
 * revision: ranges, a leading dash, and anything that is not a commit give an
 * error. The caller uses the sha for every later git read, so all reads see
 * the same revision.
 */
function resolveGitRef(ref: string, cwd: string): { sha: string } | { error: string } {
  if (ref === "" || ref.startsWith("-") || ref.includes("..") || /\s/.test(ref)) {
    return { error: `The git ref is not valid: ${ref}. Use one revision, not a range.` };
  }
  const out = runGit(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], cwd);
  const sha = out?.trim() ?? "";
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return { error: `The git ref does not name a commit: ${ref}.` };
  return { sha };
}

type GitText = { state: "text"; text: string } | { state: "absent" } | { state: "error" };

/** Read one file at a revision. An absent file is not an error. */
function readGitText(rev: string, file: string, cwd: string): GitText {
  const rel = relative(cwd, file);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return { state: "error" };
  try {
    const text = execFileSync("git", ["show", `${rev}:./${rel.split(sep).join("/")}`], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * 1024 * 1024,
    });
    return { state: "text", text };
  } catch (err) {
    const stderr = String((err as { stderr?: unknown }).stderr ?? "");
    return /does not exist in|exists on disk, but not in/.test(stderr) ? { state: "absent" } : { state: "error" };
  }
}

/**
 * Build one path policy for graph paths and supplied paths: supported
 * separators become `/`, relative paths resolve against the project root, dots
 * collapse, and symlinks resolve to the real path. A path that does not exist
 * resolves through its nearest existing parent.
 */
function makeCanonicalizer(projectRoot: string | undefined): (input: string) => string {
  const cache = new Map<string, string>();
  const real = (absolute: string): string => {
    try {
      return realpathSync(absolute);
    } catch {
      const parent = dirname(absolute);
      if (parent === absolute) return absolute;
      return join(real(parent), basename(absolute));
    }
  };
  return (input) => {
    const cached = cache.get(input);
    if (cached !== undefined) return cached;
    const normalized = input.replace(/\\/g, "/");
    const absolute = isAbsolute(normalized) ? resolve(normalized) : resolve(projectRoot ?? ".", normalized);
    const canonical = real(absolute);
    cache.set(input, canonical);
    return canonical;
  };
}

/**
 * Read the old declaration for a proposed signature. The graph signature column
 * wins when a scanner stores one. Otherwise the old text comes from git HEAD, so
 * an edited working tree never serves as the baseline. Without git, the working
 * tree counts only when the graph scan still matches it. `undefined` means the
 * old signature is unknown.
 */
function readBaseline(
  db: Database,
  root: SymbolNode,
  file: string,
  projectRoot: string | undefined,
  staleFiles: Set<string>
): Snapshot | undefined {
  if (hasColumn(db, "nodes", "signature")) {
    const stored = (db.prepare("SELECT signature FROM nodes WHERE id = ?").get(root.id) as { signature: string | null } | undefined)?.signature;
    if (stored) return snapshotFromText(stored, root.name);
  }
  if (projectRoot) {
    const head = readGitText("HEAD", file, projectRoot);
    const snapshot = head.state === "text" ? extractExport(head.text, root.name) : undefined;
    if (snapshot) return snapshot;
  }
  if (!staleFiles.has(file) && existsSync(file)) return extractExport(readFileSync(file, "utf8"), root.name);
  return undefined;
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
  lines.push(`Uncovered direct callers and implementors (${out.uncovered.length}):`);
  for (const caller of out.uncovered) lines.push(`  depth ${caller.depth}  ${caller.symbol}  ${caller.file}`);
  if (out.uncovered.length === 0) lines.push("  (none)");
  lines.push("");
  lines.push(`Uncovered transitive callers, possible impact, not in the verdict (${out.uncoveredTransitive.length}):`);
  for (const caller of out.uncoveredTransitive) lines.push(`  depth ${caller.depth}  ${caller.symbol}  ${caller.file}`);
  if (out.uncoveredTransitive.length === 0) lines.push("  (none)");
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
  if (out.message) lines.push(out.message);
  return lines.join("\n");
}

/**
 * Run the `verify` verb for one exported symbol.
 *
 * The verb resolves the symbol, lists its callers from the reach table (or the
 * edges when the table is not valid) plus its direct implementors and extenders,
 * classifies the change by text, reports direct callers in files that did not
 * change (`uncovered`) and deeper callers as possible impact
 * (`uncoveredTransitive`), evaluates the guard rules, and returns a pass, fail,
 * or unknown verdict. Only a breaking change with an uncovered direct caller,
 * or a failed guard, fails. A breaking change to a class, interface, or type
 * alias with no consumer edges in the graph is unknown: the scan records no
 * type-use edges, so coverage cannot be proven. It never writes to the database.
 *
 * @param db Graph database. A read-only handle is enough.
 * @param args Symbol, new signature or git ref, and changed files.
 * @param options Project root, output, depth, and guard-file options.
 * @returns Text or JSON output with exit code 0 (pass), 1 (fail), or 2 (usage error, unknown or ambiguous symbol, stale graph, or type consumers not in the graph).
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

  const canon = makeCanonicalizer(projectRoot);
  const canonRoot = projectRoot ? canon(projectRoot) : undefined;
  const diffMode = args.diff !== undefined;
  let changedFiles = (args.changed ?? []).map(canon);
  let baseRev = "HEAD";
  if (diffMode) {
    if (!projectRoot) return fail(options, "The project root is unknown. Cannot run git diff.");
    const resolved = resolveGitRef(args.diff!, projectRoot);
    if ("error" in resolved) return fail(options, resolved.error);
    baseRev = resolved.sha;
    const names = runGit(["diff", "-z", "--name-only", "--relative", baseRev, "--"], projectRoot);
    if (names === undefined) return fail(options, `Git diff failed for ref ${args.diff}.`);
    changedFiles = names.split("\0").filter(Boolean).map(canon);
  }

  // Resolve the symbol. Only exported declarations can be verified. A declaration
  // counts when it is exported in the working tree or at the base revision.
  const readWorking = (file: string): string | undefined => (existsSync(file) ? readFileSync(file, "utf8") : undefined);
  const isExported = (node: SymbolNode): boolean => {
    let tags: unknown;
    try {
      tags = node.tags ? JSON.parse(node.tags) : null;
    } catch {
      tags = null;
    }
    if (Array.isArray(tags) && tags.includes("exported")) return true;
    const file = canon(node.filePath);
    const texts: string[] = [];
    const working = readWorking(file);
    if (working !== undefined) texts.push(working);
    if (projectRoot) {
      const base = readGitText(baseRev, file, projectRoot);
      if (base.state === "text") texts.push(base.text);
    }
    if (texts.length > 0) return texts.some((text) => extractExport(text, node.name) !== undefined);
    return tags === null;
  };
  let candidates: SymbolNode[] = findSymbols(db, args.symbol).filter(isExported);
  // A new export has no graph node yet. In diff mode, find it in the changed files.
  if (diffMode) {
    const known = new Set(candidates.map((node) => canon(node.filePath)));
    for (const file of changedFiles) {
      if (known.has(file) || !/\.[cm]?[jt]sx?$/.test(file)) continue;
      const working = readWorking(file);
      if (working !== undefined && extractExport(working, args.symbol)) {
        candidates.push({ id: `new:${file}`, type: "new", name: args.symbol, filePath: file, lineStart: null, lineEnd: null });
        known.add(file);
      }
    }
  }
  if (args.file) {
    const wanted = canon(args.file);
    candidates = candidates.filter((node) => canon(node.filePath) === wanted);
  }
  if (candidates.length > 1) {
    const described = candidates.map((node) => ({
      id: node.id,
      symbol: node.name,
      type: node.type,
      file: projectRoot ? toRelativePath(node.filePath, projectRoot) : node.filePath,
    }));
    const text = [
      "The symbol name is ambiguous. Use --file to choose one:",
      ...described.map((candidate) => `  ${candidate.type}  ${candidate.file}  ${candidate.id}`),
    ].join("\n");
    return options.json
      ? { output: JSON.stringify({ error: "The symbol name is ambiguous.", candidates: described }), exitCode: VerifyExit.usage }
      : { output: text, exitCode: VerifyExit.usage };
  }
  if (candidates.length === 0) {
    return fail(options, `Symbol not found: ${args.symbol}. Only exported declarations can be verified.`);
  }
  const chosen = candidates[0];
  const root: SymbolNode | undefined = chosen.type === "new" ? undefined : chosen;
  const symbolFile = root?.filePath ?? chosen.filePath;
  const symbolName = chosen.name;
  const symbolFileCanon = canon(symbolFile);

  // The defining file is part of a proposed change, even when the caller omits it.
  if (!diffMode && !changedFiles.includes(symbolFileCanon)) changedFiles.push(symbolFileCanon);
  const changedSet = new Set(changedFiles);

  // Graph data for a file that changed after the scan is unreliable. The defining
  // file and the listed changed files are expected to differ. Any other stale
  // file means the caller coverage is unknown.
  const staleFiles = new Set(getStaleFiles(db).map((entry) => canon(entry.path)));
  const unexpectedStale = [...staleFiles].filter((file) => file !== symbolFileCanon && !changedSet.has(file)).sort();
  if (unexpectedStale.length > 0) {
    const shown = unexpectedStale.map((file) => (canonRoot ? toRelativePath(file, canonRoot) : file));
    return fail(
      options,
      `The graph is stale for ${shown.length} file(s) outside the changed set: ${shown.slice(0, 5).join(", ")}. Run repo-graph update <db> <file...>, then verify again.`,
      { stale: shown }
    );
  }

  // Classify the change.
  let change: VerifyChange = "none";
  let reason = "";
  if (diffMode) {
    const base = readGitText(baseRev, symbolFileCanon, projectRoot!);
    if (base.state === "error") return fail(options, `Git could not read ${toRelativePath(symbolFileCanon, canonRoot!)} at ${args.diff}.`);
    const newText = readWorking(symbolFileCanon);
    const before = base.state === "text" ? extractExport(base.text, symbolName) : undefined;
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
    const baseline = readBaseline(db, root!, symbolFileCanon, projectRoot, staleFiles);
    if (!baseline) {
      return fail(options, "old signature unknown: use --diff <ref>. The defining file changed after the scan and git HEAD has no copy of the declaration.");
    }
    const next = snapshotFromText(args.newSig, root!.name);
    if (baseline.kind === "function" && next.kind === "alias" && next.decl === "text") {
      return fail(options, "The new signature is not a function signature.");
    }
    ({ change, reason } = classifySnapshots(baseline, next));
  }

  // Callers. The verdict uses direct callers and implementors (depth 1). Deeper
  // callers stay in the output as possible impact.
  const callers = root ? describeCallers(db, readCallers(db, root, depth), projectRoot) : [];
  const notChanged = callers.filter((caller) => !changedSet.has(canon(caller.absoluteFile)));
  const uncovered = notChanged.filter((caller) => caller.depth === 1);
  const uncoveredTransitive = notChanged.filter((caller) => caller.depth > 1);

  // Guards.
  const guardsPath = options.guardsPath ?? (db.filename && db.filename !== ":memory:" ? join(dirname(db.filename), VERIFY_GUARDS_FILE) : undefined);
  let guards: Array<VerifyGuardResult & { detail: string }> = [];
  if (guardsPath) {
    const rules = loadGuardRules(guardsPath, options.guardsPath !== undefined);
    if (typeof rules === "string") return fail(options, rules);
    guards = evaluateGuards(db, rules, changedFiles, canonRoot);
  }

  const guardFailed = guards.some((guard) => !guard.pass);
  // A breaking change to a class, interface or type alias can hide type consumers:
  // the scan records implements and extends edges but no type-use edges, so an
  // empty caller list can mean consumers the graph cannot see. Never pass that
  // case. A failed guard is a proven verdict and wins over the unknown coverage.
  const coverageUnknown =
    !guardFailed && change === "breaking" && root !== undefined && TYPE_CONSUMER_NODE_TYPES.has(root.type) && callers.length === 0;
  const verdict = guardFailed || (change === "breaking" && uncovered.length > 0) ? "fail" : coverageUnknown ? "unknown" : "pass";
  const strip = ({ absoluteFile: _absoluteFile, ...caller }: VerifyCaller & { absoluteFile: string }): VerifyCaller => caller;
  const out: VerifyOutput = {
    symbol: symbolName,
    file: projectRoot ? toRelativePath(symbolFile, projectRoot) : symbolFile,
    change,
    callers: callers.map(strip),
    uncovered: uncovered.map(strip),
    uncoveredTransitive: uncoveredTransitive.map(strip),
    guards: guards.map(({ id, kind, pass }) => ({ id, kind, pass })),
    verdict,
    ...(coverageUnknown ? { message: TYPE_CONSUMERS_UNKNOWN_MESSAGE } : {}),
    freshness: buildFreshnessBlock(db, projectRoot),
  };
  const exitCode = verdict === "pass" ? VerifyExit.pass : verdict === "fail" ? VerifyExit.fail : VerifyExit.unknown;
  return {
    output: options.json ? JSON.stringify(out) : formatText(out, reason, guards.map((guard) => guard.detail)),
    exitCode,
  };
}
