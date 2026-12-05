interface DiffFileJson {
  path: string;
  status?: string;
  nodes?: { added: number | null; removed: number | null; changed: number | null };
  edges?: { added: number | null; removed: number | null };
  deltaReason?: string;
}

interface DiffTotalsJson {
  nodes: { added: number; removed: number; changed: number };
  edges: { added: number; removed: number };
}

interface DiffReportJson {
  files: DiffFileJson[];
  totals?: DiffTotalsJson;
  blastRadius?: Array<{ dependents: Array<{ path: string; group: string }> }>;
  warnings?: string[];
}

const MARKER = "<!-- repo-graph-impact -->";
const REPORT_HEADING = "## 📊 repo-graph Impact Report";
const AFFECTED_HEADING = "### 🔥 Affected Entry Points";
const DEFAULT_MAX_LENGTH = 60000;

function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/^\.\//, "");
}

function codeSpan(path: string): string {
  return `\`${normalizePath(path).replace(/`/g, "\\`").replace(/\|/g, "\\|").replace(/\r?\n/g, " ")}\``;
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

function count(value: number | null | undefined): string {
  return value === null || value === undefined ? "n/a" : String(value);
}

function fileRow(file: DiffFileJson): string {
  const nodes =
    file.nodes && file.nodes.added !== null && file.nodes.removed !== null && file.nodes.changed !== null
      ? `${file.nodes.added} added, ${file.nodes.removed} removed, ${file.nodes.changed} changed`
      : "n/a";
  const edges =
    file.edges && file.edges.added !== null && file.edges.removed !== null
      ? `${file.edges.added} added, ${file.edges.removed} removed`
      : "n/a";
  return `| ${codeSpan(file.path)} | ${cell(file.status ?? "unknown")} | ${nodes} | ${edges} |`;
}

function totals(report: DiffReportJson): DiffTotalsJson {
  if (!report.totals) throw new Error("Diff report is missing totals.");
  return report.totals;
}

/**
 * Sum the total node and edge changes for the action outputs.
 *
 * @param report Diff report returned by the CLI.
 * @returns Decimal strings for changed nodes and edges.
 */
export function summarizeChanges(report: DiffReportJson): { nodesChanged: string; edgesChanged: string } {
  const value = totals(report);
  return {
    nodesChanged: String(value.nodes.added + value.nodes.removed + value.nodes.changed),
    edgesChanged: String(value.edges.added + value.edges.removed),
  };
}

/**
 * Build the Markdown impact report from the diff JSON.
 *
 * @param report Diff report returned by the CLI.
 * @param options Run-log link and maximum report length.
 * @returns A deterministic Markdown report.
 */
export function buildImpactReport(
  report: DiffReportJson,
  options: { runUrl?: string; maxLength?: number } = {}
): string {
  const value = totals(report);
  const maxLength = options.maxLength ?? DEFAULT_MAX_LENGTH;
  const lines = [
    MARKER,
    REPORT_HEADING,
    "",
    "| Metric | Count |",
    "|--------|-------|",
    `| Nodes added | ${count(value.nodes.added)} |`,
    `| Nodes removed | ${count(value.nodes.removed)} |`,
    `| Nodes changed | ${count(value.nodes.changed)} |`,
    `| Edges added | ${count(value.edges.added)} |`,
    `| Edges removed | ${count(value.edges.removed)} |`,
  ];

  const dependents = (report.blastRadius ?? []).flatMap((entry) => entry.dependents);
  const sourceDependents = dependents.filter((entry) => entry.group === "source");
  const testDependents = dependents.filter((entry) => entry.group === "test");
  const orderedDependents = [...sourceDependents, ...testDependents];
  if (orderedDependents.length > 0) {
    lines.push("", AFFECTED_HEADING, ...orderedDependents.map((entry) => `- ${codeSpan(entry.path)}`));
  }

  const prefix = `${lines.join("\n")}\n\n<details>\n<summary>Full diff</summary>\n`;
  const fileLines = report.files.map(fileRow);
  const warningLines = (report.warnings ?? []).map((warning) => `- ${warning}`);
  const suffix = "\n</details>";
  const complete = `${prefix}${fileLines.join("\n")}${warningLines.length ? `${fileLines.length ? "\n" : ""}${warningLines.join("\n")}` : ""}${suffix}`;
  if (complete.length <= maxLength) return complete;

  const notice = options.runUrl
    ? `_Report truncated; see the run log: ${options.runUrl}._`
    : "_Report truncated._";
  const trailer = `${notice}${suffix}`;
  const available = Math.max(0, maxLength - prefix.length - trailer.length - (fileLines.length ? 1 : 0));
  let selected = "";
  for (const row of fileLines) {
    const candidate = selected ? `${selected}\n${row}` : row;
    if (candidate.length > available) break;
    selected = candidate;
  }
  let body = `${prefix}${selected}${selected ? "\n" : ""}${trailer}`;
  if (body.length > maxLength) {
    body = `${prefix.slice(0, Math.max(0, maxLength - trailer.length))}${trailer}`;
  }
  return body;
}
