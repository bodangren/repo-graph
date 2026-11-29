import {
  Project,
  SyntaxKind,
  type CallExpression,
  type ObjectLiteralExpression,
  type SourceFile,
} from "ts-morph";
import type {
  DerivedNodeExtraction,
  DerivedNodeIdentity,
  UnsupportedDerivedNode,
} from "./contract";

/** Schema declaration details needed when materializing scanner nodes. */
export interface DerivedSchemaDetails {
  name: string;
  filePath: string;
  lineStart: number;
  lineEnd: number;
  exported: boolean;
}

/** Field reference discovered while extracting a schema declaration. */
export interface DerivedFieldReference {
  fieldId: string;
  targetSchema: string;
}

/** Route details needed to preserve scanner tags alongside a stable identity. */
export interface DerivedRouteDetails {
  identity: DerivedNodeIdentity;
  tags?: string[];
}

/** Canonical field, route, schema, and relationship extraction for one file. */
export interface DerivedGraphExtraction extends DerivedNodeExtraction {
  schemas: DerivedSchemaDetails[];
  fieldReferences: DerivedFieldReference[];
  routes: DerivedRouteDetails[];
}

function addIdentity(
  identities: Map<string, DerivedNodeIdentity>,
  identity: DerivedNodeIdentity,
): void {
  identities.set(identity.id, identity);
}

function addUnsupported(
  unsupported: Map<string, UnsupportedDerivedNode>,
  entry: UnsupportedDerivedNode,
): void {
  const key = `${entry.filePath}\u0000${entry.type ?? ""}\u0000${entry.name ?? ""}\u0000${entry.declarationForm ?? ""}`;
  unsupported.set(key, entry);
}

function schemaNameForCall(call: CallExpression): string | undefined {
  const parent = call.getParent();
  if (!parent) return undefined;
  if (parent.getKind() === SyntaxKind.PropertyAssignment) {
    return parent.asKind(SyntaxKind.PropertyAssignment)?.getName();
  }
  if (parent.getKind() === SyntaxKind.VariableDeclaration) {
    return parent.asKind(SyntaxKind.VariableDeclaration)?.getName();
  }
  return undefined;
}

function addSchemaFields(
  schemaName: string,
  objectLiteral: ObjectLiteralExpression,
  sourceFile: SourceFile,
  identities: Map<string, DerivedNodeIdentity>,
  fieldReferences: Map<string, DerivedFieldReference>,
): void {
  const filePath = sourceFile.getFilePath();
  for (const property of objectLiteral.getProperties()) {
    if (property.getKind() !== SyntaxKind.PropertyAssignment) continue;
    const assignment = property.asKind(SyntaxKind.PropertyAssignment)!;
    const fieldName = assignment.getName();
    const fieldId = `field:${filePath}:${schemaName}.${fieldName}`;
    addIdentity(identities, {
      id: fieldId,
      type: "field",
      name: `${schemaName}.${fieldName}`,
      filePath,
      lineStart: assignment.getStartLineNumber(),
      lineEnd: assignment.getEndLineNumber(),
    });

    const initializer = assignment.getInitializer();
    if (initializer?.getKind() !== SyntaxKind.CallExpression) continue;
    const call = initializer.asKind(SyntaxKind.CallExpression)!;
    if (call.getExpression().getText() !== "v.id") continue;
    const argument = call.getArguments()[0];
    if (argument?.getKind() !== SyntaxKind.StringLiteral) continue;
    fieldReferences.set(fieldId, {
      fieldId,
      targetSchema: argument.asKind(SyntaxKind.StringLiteral)!.getLiteralValue(),
    });
  }
}

function addSchema(
  schemaName: string,
  objectLiteral: ObjectLiteralExpression,
  sourceFile: SourceFile,
  lineStart: number,
  lineEnd: number,
  exported: boolean,
  schemas: Map<string, DerivedSchemaDetails>,
  identities: Map<string, DerivedNodeIdentity>,
  fieldReferences: Map<string, DerivedFieldReference>,
): void {
  const filePath = sourceFile.getFilePath();
  const key = `${filePath}\u0000${schemaName}`;
  if (!schemas.has(key)) {
    schemas.set(key, { name: schemaName, filePath, lineStart, lineEnd, exported });
  }
  addSchemaFields(schemaName, objectLiteral, sourceFile, identities, fieldReferences);
}

function exportedVariableStatement(node: CallExpression): boolean {
  let current = node.getParent();
  while (current && current.getKind() !== SyntaxKind.SourceFile) {
    if (current.getKind() === SyntaxKind.VariableStatement) {
      return current.asKind(SyntaxKind.VariableStatement)!.isExported();
    }
    current = current.getParent();
  }
  return false;
}

function extractSchemas(
  sourceFile: SourceFile,
  schemas: Map<string, DerivedSchemaDetails>,
  identities: Map<string, DerivedNodeIdentity>,
  fieldReferences: Map<string, DerivedFieldReference>,
  unsupported: Map<string, UnsupportedDerivedNode>,
): void {
  const filePath = sourceFile.getFilePath();
  for (const statement of sourceFile.getVariableStatements()) {
    if (!statement.isExported()) continue;
    for (const declaration of statement.getDeclarations()) {
      const initializer = declaration.getInitializer();
      if (initializer?.getKind() !== SyntaxKind.ObjectLiteralExpression) continue;
      addSchema(
        declaration.getName(),
        initializer.asKind(SyntaxKind.ObjectLiteralExpression)!,
        sourceFile,
        declaration.getStartLineNumber(),
        declaration.getEndLineNumber(),
        true,
        schemas,
        identities,
        fieldReferences,
      );
    }
  }

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const form = call.getExpression().getText();
    if (form !== "defineTable" && form !== "z.object") continue;
    const argument = call.getArguments()[0];
    const schemaName = schemaNameForCall(call);
    if (argument?.getKind() !== SyntaxKind.ObjectLiteralExpression && exportedVariableStatement(call)) {
      addUnsupported(unsupported, {
        filePath,
        type: "field",
        name: schemaName,
        declarationForm: form,
        reason: "schema-fields-require-an-object-literal",
      });
      continue;
    }
    if (!schemaName || argument?.getKind() !== SyntaxKind.ObjectLiteralExpression) {
      addUnsupported(unsupported, {
        filePath,
        type: "field",
        name: schemaName,
        declarationForm: form,
        reason: "schema-name-could-not-be-reconstructed",
      });
      continue;
    }
    addSchema(
      schemaName,
      argument.asKind(SyntaxKind.ObjectLiteralExpression)!,
      sourceFile,
      call.getStartLineNumber(),
      call.getEndLineNumber(),
      exportedVariableStatement(call),
      schemas,
      identities,
      fieldReferences,
    );
  }
}

function pathParams(path: string): string[] {
  const params: string[] = [];
  const matcher = /\[(?:\.\.\.)?([^\]]+)\]/g;
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(path)) !== null) params.push(match[1]);
  return params;
}

/** HTTP methods recognized as route handlers in Next.js route files. */
const ROUTE_HANDLER_METHODS: readonly string[] = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

function routeMode(sourceFile: SourceFile): string | undefined {
  for (const statement of sourceFile.getVariableStatements()) {
    if (!statement.isExported()) continue;
    for (const declaration of statement.getDeclarations()) {
      if (declaration.getName() !== "mode") continue;
      const initializer = declaration.getInitializer();
      if (initializer?.getKind() === SyntaxKind.StringLiteral) {
        return initializer.asKind(SyntaxKind.StringLiteral)!.getLiteralValue();
      }
    }
  }
  return undefined;
}

function addRoute(
  sourceFile: SourceFile,
  identities: Map<string, DerivedNodeIdentity>,
  routes: Map<string, DerivedRouteDetails>,
  method: string,
  path: string,
  lineStart?: number,
  lineEnd?: number,
  tags?: string[],
): void {
  const filePath = sourceFile.getFilePath();
  const normalizedMethod = method.toUpperCase();
  const id = `route:${filePath}:${normalizedMethod}:${path}`;
  const identity: DerivedNodeIdentity = {
    id,
    type: "route",
    name: `${normalizedMethod} ${path}`,
    filePath,
    ...(lineStart === undefined ? {} : { lineStart }),
    ...(lineEnd === undefined ? {} : { lineEnd }),
  };
  addIdentity(identities, identity);
  routes.set(id, { identity, ...(tags && tags.length > 0 ? { tags } : {}) });
}

function routePathFromFile(filePath: string, marker: "route.ts" | "page."): string {
  const appIndex = filePath.indexOf("/app/");
  const routePath = appIndex >= 0
    ? filePath.slice(appIndex + 4, filePath.lastIndexOf(`/${marker}`))
    : filePath;
  return routePath;
}

function extractRoutes(
  sourceFile: SourceFile,
  identities: Map<string, DerivedNodeIdentity>,
  routes: Map<string, DerivedRouteDetails>,
  unsupported: Map<string, UnsupportedDerivedNode>,
): void {
  const filePath = sourceFile.getFilePath();
  const fileNodeRoute = filePath.includes("/app/") || filePath.includes("\\app\\");
  const isRoute = filePath.endsWith("/route.ts") || filePath.endsWith("\\route.ts");
  const isPage = filePath.endsWith("/page.tsx") || filePath.endsWith("\\page.tsx")
    || filePath.endsWith("/page.ts") || filePath.endsWith("\\page.ts");

  if (fileNodeRoute && isRoute) {
    const mode = routeMode(sourceFile);
    const rawPath = routePathFromFile(filePath, "route.ts");
    const normalizedPath = rawPath.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, ":$1");
    const tags = [
      ...pathParams(rawPath).map((param) => `param:${param}`),
      ...(mode ? [`mode:${mode}`] : []),
    ];
    for (const functionDeclaration of sourceFile.getFunctions()) {
      const name = functionDeclaration.getName();
      if (!name) continue;
      const method = name.toUpperCase();
      if (ROUTE_HANDLER_METHODS.includes(method)) {
        addRoute(sourceFile, identities, routes, method, normalizedPath, functionDeclaration.getStartLineNumber(), functionDeclaration.getEndLineNumber(), tags);
      }
    }
    // Exported arrow or function-expression handlers, e.g.
    // `export const GET = () => new Response()`. Non-handler exports (a
    // non-method name or a non-function initializer) are ignored.
    for (const statement of sourceFile.getVariableStatements()) {
      if (!statement.isExported()) continue;
      for (const declaration of statement.getDeclarations()) {
        const method = declaration.getName().toUpperCase();
        if (!ROUTE_HANDLER_METHODS.includes(method)) continue;
        const initializer = declaration.getInitializer();
        if (initializer?.getKind() !== SyntaxKind.ArrowFunction && initializer?.getKind() !== SyntaxKind.FunctionExpression) continue;
        addRoute(sourceFile, identities, routes, method, normalizedPath, declaration.getStartLineNumber(), declaration.getEndLineNumber(), tags);
      }
    }
  }

  if (fileNodeRoute && isPage) {
    const mode = routeMode(sourceFile);
    const rawPath = routePathFromFile(filePath, "page.");
    const normalizedPath = rawPath.replace(/\[(?:\.\.\.)?([^\]]+)\]/g, ":$1");
    addRoute(
      sourceFile,
      identities,
      routes,
      "GET",
      normalizedPath,
      undefined,
      undefined,
      [
        ...pathParams(rawPath).map((param) => `param:${param}`),
        ...(mode ? [`mode:${mode}`] : []),
      ],
    );
  }

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const expression = call.getExpression().getText();
    const args = call.getArguments();
    const honoMatch = expression.match(/^(\w+)\.(\w+)$/);
    if (honoMatch && args.length >= 2 && args[0].getKind() === SyntaxKind.StringLiteral) {
      const method = honoMatch[2].toLowerCase();
      const path = args[0].asKind(SyntaxKind.StringLiteral)!.getLiteralValue();
      if (["get", "post", "put", "delete", "patch"].includes(method)) {
        addRoute(sourceFile, identities, routes, method, path, call.getStartLineNumber(), call.getEndLineNumber());
      } else if (["options", "head", "connect", "trace", "all", "route"].includes(method)) {
        addUnsupported(unsupported, {
          filePath,
          type: "route",
          name: `${method.toUpperCase()} ${path}`,
          declarationForm: `hono:${method}`,
          reason: "route-method-is-not-supported-by-the-scanner",
        });
      }
    }

    const trpcMatch = expression.match(/^(?:\w+\.)*router\.(\w+)$/);
    if (!trpcMatch) continue;
    const method = trpcMatch[1].toLowerCase();
    if (["query", "mutation"].includes(method)) {
      let name: string | undefined;
      if (args.length >= 2 && args[0].getKind() === SyntaxKind.StringLiteral) {
        name = args[0].asKind(SyntaxKind.StringLiteral)!.getLiteralValue();
      } else if (args.length >= 1) {
        let current = call.getParent();
        const pathParts: string[] = [];
        while (current && current.getKind() !== SyntaxKind.SourceFile) {
          if (current.getKind() === SyntaxKind.PropertyAssignment) {
            pathParts.unshift(current.asKind(SyntaxKind.PropertyAssignment)!.getName());
          }
          current = current.getParent();
        }
        if (pathParts.length > 0) name = pathParts.join(".");
      }
      if (name) addRoute(sourceFile, identities, routes, method, name, call.getStartLineNumber(), call.getEndLineNumber());
    } else if (args.length >= 1) {
      addUnsupported(unsupported, {
        filePath,
        type: "route",
        declarationForm: `trpc:${method}`,
        reason: "router-procedure-is-not-supported-by-the-scanner",
      });
    }
  }
}

const sourceFileCache = new WeakMap<object, DerivedGraphExtraction>();

/**
 * Extract canonical derived identities from an already-loaded source file.
 *
 * @param sourceFile Existing ts-morph source file owned by the scanner project.
 * @returns Cached field, route, schema, and relationship extraction.
 */
export function extractDerivedGraphFromSourceFile(sourceFile: SourceFile): DerivedGraphExtraction {
  const cached = sourceFileCache.get(sourceFile);
  if (cached) return cached;
  const identities = new Map<string, DerivedNodeIdentity>();
  const schemas = new Map<string, DerivedSchemaDetails>();
  const fieldReferences = new Map<string, DerivedFieldReference>();
  const routes = new Map<string, DerivedRouteDetails>();
  const unsupported = new Map<string, UnsupportedDerivedNode>();
  extractSchemas(sourceFile, schemas, identities, fieldReferences, unsupported);
  extractRoutes(sourceFile, identities, routes, unsupported);
  const extraction: DerivedGraphExtraction = {
    filePath: sourceFile.getFilePath(),
    identities: Array.from(identities.values()).sort((left, right) => left.id.localeCompare(right.id)),
    unsupported: Array.from(unsupported.values()).sort((left, right) =>
      (left.filePath.localeCompare(right.filePath))
      || (left.name ?? "").localeCompare(right.name ?? "")
      || left.reason.localeCompare(right.reason),
    ),
    schemas: Array.from(schemas.values()).sort((left, right) => left.name.localeCompare(right.name)),
    fieldReferences: Array.from(fieldReferences.values()).sort((left, right) => left.fieldId.localeCompare(right.fieldId)),
    routes: Array.from(routes.values()).sort((left, right) => left.identity.id.localeCompare(right.identity.id)),
  };
  sourceFileCache.set(sourceFile, extraction);
  return extraction;
}

/**
 * Extract the canonical scanner-derived identities and relationships for one file.
 *
 * @param sourceText Current source text for the file.
 * @param filePath Stable absolute or project-relative file path.
 * @returns Field and route identities plus scanner materialization details.
 */
export function extractDerivedGraph(sourceText: string, filePath: string): DerivedGraphExtraction {
  const project = new Project({
    useInMemoryFileSystem: true,
    skipFileDependencyResolution: true,
    skipLoadingLibFiles: true,
  });
  let sourceFile: SourceFile | undefined;
  try {
    sourceFile = project.createSourceFile(filePath, sourceText, { overwrite: true });
    return extractDerivedGraphFromSourceFile(sourceFile);
  } catch {
    return {
      filePath,
      identities: [],
      unsupported: [{ filePath, reason: "source-could-not-be-parsed" }],
      schemas: [],
      fieldReferences: [],
      routes: [],
    };
  } finally {
    sourceFile?.forget();
  }
}

/**
 * Extract only the canonical field and route identities for standalone audits.
 *
 * @param sourceText Current source text for the file.
 * @param filePath Stable absolute or project-relative file path.
 * @returns Shared derived-node extraction contract.
 */
export function extractDerivedNodes(sourceText: string, filePath: string): DerivedNodeExtraction {
  const extraction = extractDerivedGraph(sourceText, filePath);
  return {
    filePath: extraction.filePath,
    identities: extraction.identities,
    unsupported: extraction.unsupported,
  };
}
