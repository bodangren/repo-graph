import { Project, SyntaxKind, type SourceFile } from "ts-morph";
import type { GraphNode, GraphEdge, EdgeType } from "./contract";
import { extractDerivedGraphFromSourceFile } from "./derived-extraction";

// ── Runtime Schema Extraction Pass (S1) ────────────────────────────────────

/**
 * Extract runtime schema and field nodes from a TypeScript project.
 *
 * @param project Project to inspect.
 * @param packageMap Optional file-to-package ownership map.
 * @returns Schema nodes and their graph edges.
 */
export function scanSchemas(
  project: Project,
  packageMap?: Map<string, string>
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  for (const sourceFile of project.getSourceFiles()) {
    const filePath = sourceFile.getFilePath();
    const packageId = packageMap?.get(filePath);
    const extraction = extractDerivedGraphFromSourceFile(sourceFile);
    const fields = extraction.identities.filter((identity) => identity.type === "field");
    const schemaNames = new Set(extraction.schemas.map((schema) => schema.name));
    for (const schema of extraction.schemas) {
      const schemaId = `schema:${filePath}:${schema.name}`;
      nodes.push({
        id: schemaId,
        type: "schema",
        name: schema.name,
        filePath,
        lineStart: schema.lineStart,
        lineEnd: schema.lineEnd,
        tags: schema.exported ? ["exported"] : undefined,
        packageId,
      });
      edges.push({ source: `file:${filePath}`, target: schemaId, type: "contains", direction: "forward", weight: 1.0 });
    }
    for (const field of fields) {
      const schemaName = field.name.slice(0, field.name.indexOf("."));
      if (!schemaNames.has(schemaName)) continue;
      nodes.push({
        id: field.id,
        type: "field",
        name: field.name,
        filePath,
        lineStart: field.lineStart,
        lineEnd: field.lineEnd,
        packageId,
      });
      edges.push({ source: `schema:${filePath}:${schemaName}`, target: field.id, type: "has_field", direction: "forward", weight: 1.0 });
    }
    for (const reference of extraction.fieldReferences) {
      edges.push({ source: reference.fieldId, target: `schema:*:${reference.targetSchema}`, type: "references", direction: "forward", weight: 1.0 });
    }
  }

  return { nodes, edges };
}

// ── Framework-Aware Edge Extraction Pass (S2) ──────────────────────────────

/**
 * Extract framework-specific relationships from a TypeScript project.
 *
 * @param project Project to inspect.
 * @param packageMap Optional file-to-package ownership map.
 * @returns Framework-derived graph edges.
 */
export function scanFrameworkEdges(
  project: Project,
  packageMap?: Map<string, string>
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const edges: GraphEdge[] = [];

  function addEdge(source: string, target: string, type: EdgeType): void {
    edges.push({ source, target, type, direction: "forward", weight: 1.0 });
  }

  for (const sourceFile of project.getSourceFiles()) {
    const filePath = sourceFile.getFilePath();

    // Helper to scan a function body for framework patterns
    function scanFunctionBody(
      body: import("ts-morph").Node,
      sourceId: string
    ): void {
      // Call expressions
      for (const call of body.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const expr = call.getExpression();
        const exprText = expr.getText();

        // useQuery(api.x.y)
        if (exprText === "useQuery" || exprText === "useSuspenseQuery") {
          const target = extractApiFunctionTarget(call);
          if (target) addEdge(sourceId, target, "queries");
        }
        // useMutation(api.x.y)
        else if (exprText === "useMutation") {
          const target = extractApiFunctionTarget(call);
          if (target) addEdge(sourceId, target, "mutates");
        }
        // useHook()
        else if (exprText.startsWith("use") && !exprText.includes(".")) {
          addEdge(sourceId, `function:*:${exprText}`, "uses_hook");
        }
      }

      // JSX self-closing elements
      for (const jsx of body.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement)) {
        const tag = jsx.getTagNameNode().getText();
        if (isComponentName(tag)) {
          addEdge(sourceId, `function:*:${tag}`, "renders");
        }
      }

      // JSX opening elements (regular JSX elements)
      for (const jsx of body.getDescendantsOfKind(SyntaxKind.JsxElement)) {
        const open = jsx.getOpeningElement();
        const tag = open.getTagNameNode().getText();
        if (isComponentName(tag)) {
          addEdge(sourceId, `function:*:${tag}`, "renders");
        }
      }
    }

    // Named function declarations
    for (const func of sourceFile.getFunctions()) {
      const name = func.getName() || "anonymous";
      const id = `function:${filePath}:${name}`;
      const body = func.getBody();
      if (body) scanFunctionBody(body, id);
    }

    // Arrow functions in variable declarations
    for (const stmt of sourceFile.getVariableStatements()) {
      for (const decl of stmt.getDeclarations()) {
        const init = decl.getInitializer();
        if (init?.getKind() === SyntaxKind.ArrowFunction) {
          const arrow = init.asKind(SyntaxKind.ArrowFunction)!;
          const name = decl.getName();
          const id = `function:${filePath}:${name}`;
          const body = arrow.getBody();
          if (body) scanFunctionBody(body, id);
        }
      }
    }
  }

  return { nodes: [], edges };
}

function isComponentName(tag: string): boolean {
  // Component names start with uppercase; intrinsic elements (div, span) are lowercase
  if (tag.length === 0) return false;
  const first = tag[0];
  return first >= "A" && first <= "Z";
}

// ── String-Literal Tracking Pass (FR1) ─────────────────────────────────────

/**
 * Extract string-literal references and query-like relationships.
 *
 * @param project Project to inspect.
 * @param packageMap Optional file-to-package ownership map.
 * @returns String-derived graph edges.
 */
export function scanStringLiterals(
  project: Project,
  packageMap?: Map<string, string>
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const edges: GraphEdge[] = [];

  function addEdge(source: string, target: string, type: EdgeType, metadata?: string): void {
    edges.push({ source, target, type, direction: "forward", weight: 1.0, metadata });
  }

  for (const sourceFile of project.getSourceFiles()) {
    const filePath = sourceFile.getFilePath();

    function scanFunctionBody(body: import("ts-morph").Node, sourceId: string): void {
      for (const call of body.getDescendantsOfKind(SyntaxKind.CallExpression)) {
        const expr = call.getExpression();
        const exprText = expr.getText();
        const args = call.getArguments();

        // fetch('/api/...')
        if (exprText === "fetch" && args.length > 0) {
          const meta = extractStringMetadata(args[0]);
          if (meta) {
            addEdge(sourceId, "function:*:fetch", "calls", JSON.stringify({ string_literal: meta }));
          } else {
            addEdge(sourceId, "function:*:fetch", "calls");
          }
        }
        // router.push('/...')
        else if (exprText === "router.push" && args.length > 0) {
          const meta = extractStringMetadata(args[0]);
          if (meta) {
            addEdge(sourceId, "function:*:router.push", "calls", JSON.stringify({ string_literal: meta }));
          } else {
            addEdge(sourceId, "function:*:router.push", "calls");
          }
        }
        // eq(column, value)
        else if (exprText === "eq" && args.length >= 2) {
          const colRef = extractPropertyChain(args[0]);
          const valRef = extractValueRef(args[1]);
          if (colRef || valRef) {
            const metadata: Record<string, string> = {};
            if (colRef) metadata.column_ref = colRef;
            if (valRef) metadata.value_ref = valRef;
            addEdge(sourceId, "function:*:eq", "calls", JSON.stringify(metadata));
          } else {
            addEdge(sourceId, "function:*:eq", "calls");
          }
        }
      }

      // SQL template tags: sql`SELECT ...`
      for (const tpl of body.getDescendantsOfKind(SyntaxKind.TaggedTemplateExpression)) {
        const tag = tpl.getTag().getText();
        if (tag === "sql") {
          const template = tpl.getTemplate();
          if (template.getKind() === SyntaxKind.TemplateExpression || template.getKind() === SyntaxKind.NoSubstitutionTemplateLiteral) {
            const queryText = template.getText().slice(1, -1); // Remove backticks
            addEdge(sourceId, "function:*:sql", "calls", JSON.stringify({ query_template: queryText }));
          }
        }
      }
    }

    // Named function declarations
    for (const func of sourceFile.getFunctions()) {
      const name = func.getName() || "anonymous";
      const id = `function:${filePath}:${name}`;
      const body = func.getBody();
      if (body) scanFunctionBody(body, id);
    }

    // Arrow functions in variable declarations
    for (const stmt of sourceFile.getVariableStatements()) {
      for (const decl of stmt.getDeclarations()) {
        const init = decl.getInitializer();
        if (init?.getKind() === SyntaxKind.ArrowFunction) {
          const arrow = init.asKind(SyntaxKind.ArrowFunction)!;
          const name = decl.getName();
          const id = `function:${filePath}:${name}`;
          const body = arrow.getBody();
          if (body) scanFunctionBody(body, id);
        }
      }
    }
  }

  return { nodes: [], edges };
}

function extractStringMetadata(arg: import("ts-morph").Node): string | undefined {
  if (arg.getKind() === SyntaxKind.StringLiteral) {
    return arg.asKind(SyntaxKind.StringLiteral)!.getLiteralValue();
  }
  return undefined;
}

function extractPropertyChain(arg: import("ts-morph").Node): string | undefined {
  if (arg.getKind() === SyntaxKind.PropertyAccessExpression) {
    const parts: string[] = [];
    let current: import("ts-morph").Node = arg;
    while (current.getKind() === SyntaxKind.PropertyAccessExpression) {
      const pa = current.asKind(SyntaxKind.PropertyAccessExpression)!;
      parts.unshift(pa.getName());
      current = pa.getExpression();
    }
    if (current.getKind() === SyntaxKind.Identifier) {
      parts.unshift(current.asKind(SyntaxKind.Identifier)!.getText());
    }
    return parts.join(".");
  }
  return undefined;
}

function extractValueRef(arg: import("ts-morph").Node): string | undefined {
  if (arg.getKind() === SyntaxKind.Identifier) {
    return arg.asKind(SyntaxKind.Identifier)!.getText();
  }
  if (arg.getKind() === SyntaxKind.StringLiteral) {
    return arg.asKind(SyntaxKind.StringLiteral)!.getLiteralValue();
  }
  return undefined;
}

function extractApiFunctionTarget(call: import("ts-morph").CallExpression): string | undefined {
  const args = call.getArguments();
  if (args.length === 0) return undefined;
  const arg = args[0];

  // Expect api.module.function as chained property accesses
  if (arg.getKind() === SyntaxKind.PropertyAccessExpression) {
    const parts: string[] = [];
    let current: import("ts-morph").Node = arg;
    while (current.getKind() === SyntaxKind.PropertyAccessExpression) {
      const pa = current.asKind(SyntaxKind.PropertyAccessExpression)!;
      parts.unshift(pa.getName());
      current = pa.getExpression();
    }
    if (current.getKind() === SyntaxKind.Identifier) {
      // Accept any root identifier name — the caller already verified it's
      // useQuery/useMutation, so the argument semantics are correct.
      return `function:*:${parts.join(".")}`;
    }
  }
  return undefined;
}


// ── Param-Flow / Taint Extraction Pass (FR2) ───────────────────────────────

/**
 * Extract parameter-flow and taint relationships.
 *
 * @param project Project to inspect.
 * @param packageMap Optional file-to-package ownership map.
 * @returns Parameter nodes and their graph edges.
 */
export function scanParamFlow(
  project: Project,
  packageMap?: Map<string, string>
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];

  function addNode(node: GraphNode): void {
    nodes.push(node);
  }

  function addEdge(source: string, target: string, type: EdgeType): void {
    edges.push({ source, target, type, direction: "forward", weight: 1.0 });
  }

  for (const sourceFile of project.getSourceFiles()) {
    const filePath = sourceFile.getFilePath();

    function extractParams(func: import("ts-morph").FunctionDeclaration | import("ts-morph").ArrowFunction, funcName: string): void {
      const funcId = `function:${filePath}:${funcName}`;
      const params = func.getParameters();

      for (const param of params) {
        // Handle destructured params: { lessonId }
        if (param.getKind() === SyntaxKind.Parameter) {
          const paramNode = param.asKind(SyntaxKind.Parameter)!;
          const nameNode = paramNode.getNameNode();

          if (nameNode.getKind() === SyntaxKind.ObjectBindingPattern) {
            const binding = nameNode.asKind(SyntaxKind.ObjectBindingPattern)!;
            for (const element of binding.getElements()) {
              const paramName = element.getName();
              const paramId = `param:${filePath}:${funcName}:${paramName}`;
              addNode({
                id: paramId,
                type: "param",
                name: paramName,
                filePath,
                lineStart: element.getStartLineNumber(),
                lineEnd: element.getEndLineNumber(),
                tags: ["destructured"],
              });
              addEdge(paramId, funcId, "param_flow");
            }
          } else if (nameNode.getKind() === SyntaxKind.Identifier) {
            const paramName = nameNode.asKind(SyntaxKind.Identifier)!.getText();
            const paramId = `param:${filePath}:${funcName}:${paramName}`;
            addNode({
              id: paramId,
              type: "param",
              name: paramName,
              filePath,
              lineStart: paramNode.getStartLineNumber(),
              lineEnd: paramNode.getEndLineNumber(),
            });
            addEdge(paramId, funcId, "param_flow");
          }
        }
      }
    }

    for (const func of sourceFile.getFunctions()) {
      const name = func.getName() || "anonymous";
      extractParams(func, name);
    }

    for (const stmt of sourceFile.getVariableStatements()) {
      for (const decl of stmt.getDeclarations()) {
        const init = decl.getInitializer();
        if (init?.getKind() === SyntaxKind.ArrowFunction) {
          const arrow = init.asKind(SyntaxKind.ArrowFunction)!;
          extractParams(arrow, decl.getName());
        }
      }
    }
  }

  return { nodes, edges };
}

// ── Route Discovery Pass (FR3) ─────────────────────────────────────────────

/**
 * Discover canonical route identities and materialize route graph nodes.
 *
 * @param project Project to inspect.
 * @param packageMap Optional file-to-package ownership map.
 * @returns Route nodes and their graph edges.
 */
export function scanRoutes(
  project: Project,
  packageMap?: Map<string, string>,
): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = [];
  const edges: GraphEdge[] = [];
  for (const sourceFile of project.getSourceFiles()) {
    const filePath = sourceFile.getFilePath();
    const extraction = extractDerivedGraphFromSourceFile(sourceFile);
    for (const route of extraction.routes) {
      nodes.push({
        id: route.identity.id,
        type: "route",
        name: route.identity.name,
        filePath,
        lineStart: route.identity.lineStart,
        lineEnd: route.identity.lineEnd,
        tags: route.tags,
        packageId: packageMap?.get(filePath),
      });
      edges.push({
        source: `file:${filePath}`,
        target: route.identity.id,
        type: "contains",
        direction: "forward",
        weight: 1.0,
      });
    }
  }
  return { nodes, edges };
}

// The core scanner is kept in its own module so the two-pass identity and
// call-resolution contract can evolve without duplicating the enrichment
// passes below. The re-export preserves the public scanner API.
export { scanProject } from "./scanner-core";
