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

interface NeutraliseOptions {
  codeSpan?: boolean;
  tableCell?: boolean;
}

const MARKER = "<!-- repo-graph-impact -->";
const REPORT_HEADING = "## 📊 repo-graph Impact Report";
const AFFECTED_HEADING = "### 🔥 Affected Entry Points";
const DEFAULT_MAX_LENGTH = 60000;

function hasUnknownCounts(file: DiffFileJson): boolean {
  const nodesUnknown =
    !file.nodes ||
    (file.nodes.added === null && file.nodes.removed === null && file.nodes.changed === null);
  const edgesUnknown = !file.edges || (file.edges.added === null && file.edges.removed === null);
  return nodesUnknown && edgesUnknown;
}

function hasOnlyUnknownCounts(report: DiffReportJson): boolean {
  return report.files.length > 0 && report.files.every(hasUnknownCounts);
}

function escapeControls(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, (character) =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}

function longestBacktickRun(value: string): number {
  let longest = 0;
  for (const match of value.matchAll(/`+/g)) longest = Math.max(longest, match[0].length);
  return longest;
}

function escapeMarkdown(value: string): string {
  return value.replace(/([@#<\[!`])/g, "\\$1");
}

function neutralise(value: string, options: NeutraliseOptions = {}): string {
  const normalized = escapeControls(value.replace(/\\/g, "/").replace(/^\.\//, ""));
  if (options.codeSpan) {
    const delimiter = "`".repeat(longestBacktickRun(normalized) + 1);
    const padded = normalized.startsWith("`") || normalized.endsWith("`") ? ` ${normalized} ` : normalized;
    const content = options.tableCell ? padded.replace(/\|/g, "\\|") : padded;
    return `${delimiter}${content}${delimiter}`;
  }
  const text = escapeMarkdown(normalized);
  return options.tableCell ? text.replace(/\|/g, "\\|") : text;
}

function fileCountText(file: DiffFileJson): { nodes: string; edges: string } {
  const nodes =
    file.nodes &&
    file.nodes.added !== null &&
    file.nodes.removed !== null &&
    file.nodes.changed !== null
      ? `${file.nodes.added} added, ${file.nodes.removed} removed, ${file.nodes.changed} changed`
      : "n/a";
  const edges =
    file.edges && file.edges.added !== null && file.edges.removed !== null
      ? `${file.edges.added} added, ${file.edges.removed} removed`
      : "n/a";
  return { nodes, edges };
}

function fileRow(file: DiffFileJson): string {
  const counts = fileCountText(file);
  return `| ${neutralise(file.path, { codeSpan: true, tableCell: true })} | ${neutralise(file.status ?? "unknown", { tableCell: true })} | ${counts.nodes} | ${counts.edges} |`;
}

function warningRow(warning: string): string {
  const normalized = escapeControls(warning.replace(/\\/g, "/").replace(/^\.\//, ""));
  const hasPathOrUrl = /\/[A-Za-z0-9]/.test(normalized);
  return `- ${neutralise(warning, { codeSpan: hasPathOrUrl, tableCell: true })}`;
}

function metricRows(value: DiffTotalsJson, countsUnknown: boolean): string[] {
  const metric = (count: number): string => (countsUnknown ? "n/a" : String(count));
  return [
    `| Nodes added | ${metric(value.nodes.added)} |`,
    `| Nodes removed | ${metric(value.nodes.removed)} |`,
    `| Nodes changed | ${metric(value.nodes.changed)} |`,
    `| Edges added | ${metric(value.edges.added)} |`,
    `| Edges removed | ${metric(value.edges.removed)} |`,
  ];
}

function totals(report: DiffReportJson): DiffTotalsJson {
  if (!report.totals) throw new Error("Diff report is missing totals.");
  return report.totals;
}

function affectedPaths(report: DiffReportJson): string[] {
  const groups = { source: new Set<string>(), test: new Set<string>() };
  for (const entry of report.blastRadius ?? []) {
    for (const dependent of entry.dependents) {
      const path = dependent.path.replace(/\\/g, "/").replace(/^\.\//, "");
      if (dependent.group === "source") groups.source.add(path);
      else if (dependent.group === "test" && !groups.source.has(path)) groups.test.add(path);
    }
  }
  for (const path of groups.source) groups.test.delete(path);
  return [...groups.source, ...groups.test];
}

function reportHeader(value: DiffTotalsJson, countsUnknown: boolean): string {
  const lines = [
    MARKER,
    REPORT_HEADING,
    "",
    "| Metric | Count |",
    "|--------|-------|",
    ...metricRows(value, countsUnknown),
  ];
  if (countsUnknown) lines.push("", "Counts are unknown for all changed files.");
  return lines.join("\n");
}

function affectedLines(report: DiffReportJson): string[] {
  const dependents = affectedPaths(report);
  return dependents.length > 0
    ? [AFFECTED_HEADING, ...dependents.map((path) => `- ${neutralise(path, { codeSpan: true })}`)]
    : [];
}

const DETAILS_PREFIX = "\n\n<details>\n<summary>Full diff</summary>\n\n";
const DETAILS_HEADER = ["| File | Status | Nodes | Edges |", "|------|--------|-------|-------|"];
const DETAILS_SUFFIX = "\n</details>";

function truncationNotice(runUrl?: string): string {
  const link = runUrl ? `; see the run log: ${neutralise(runUrl)}` : "";
  return `_Report truncated${link}._`;
}

function assembleBody(header: string, affected: string[], rows: string[], notice?: string): string {
  const affectedBlock = affected.length > 0 ? `\n\n${affected.join("\n")}` : "";
  const detailRows = notice ? [...rows, "", notice] : rows;
  return `${header}${affectedBlock}${DETAILS_PREFIX}${detailRows.join("\n")}${DETAILS_SUFFIX}`;
}

function truncatedBody(
  header: string,
  affected: string[],
  fileRows: string[],
  warningRows: string[],
  notice: string,
  maxLength: number
): string {
  const fixed = `${header}${DETAILS_PREFIX}${DETAILS_HEADER.join("\n")}${DETAILS_SUFFIX}`;
  const minFileRow = fileRows.find((row) =>
    assembleBody(header, [], [...DETAILS_HEADER, row], notice).length <= maxLength
  );
  if (fixed.length + notice.length + (minFileRow ? minFileRow.length + 1 : 0) > maxLength) {
    const minimal = `${MARKER}\n${notice}`;
    return minimal.length <= maxLength ? minimal : MARKER.slice(0, Math.max(0, maxLength));
  }

  const selectedAffected: string[] = [];
  const selectedRows = [...DETAILS_HEADER];
  const selectedFileRows: string[] = [];
  const selectedWarnings: string[] = [];
  const fits = (candidateAffected: string[], candidateRows: string[]): boolean =>
    assembleBody(header, candidateAffected, candidateRows, notice).length <= maxLength;

  for (const line of affected) {
    const candidateAffected = [...selectedAffected, line];
    const canKeepFileRow =
      minFileRow === undefined || fits(candidateAffected, [...selectedRows, minFileRow]);
    if (canKeepFileRow && fits(candidateAffected, [...selectedRows, ...selectedFileRows, ...selectedWarnings])) {
      selectedAffected.push(line);
    } else {
      break;
    }
  }

  for (const row of fileRows) {
    const candidate = [...selectedRows, ...selectedFileRows, row, ...selectedWarnings];
    if (fits(selectedAffected, candidate)) selectedFileRows.push(row);
  }
  for (const row of warningRows) {
    const candidate = [...selectedRows, ...selectedFileRows, ...selectedWarnings, row];
    if (fits(selectedAffected, candidate)) selectedWarnings.push(row);
  }
  if (selectedFileRows.length === 0 && minFileRow) selectedFileRows.push(minFileRow);
  return assembleBody(header, selectedAffected, [...selectedRows, ...selectedFileRows, ...selectedWarnings], notice);
}

/**
 * Sum the total node and edge changes for the action outputs.
 *
 * @param report Diff report returned by the CLI.
 * @returns Decimal strings, or `unknown` when every changed file has null counts.
 */
export function summarizeChanges(report: DiffReportJson): { nodesChanged: string; edgesChanged: string } {
  const value = totals(report);
  if (hasOnlyUnknownCounts(report)) return { nodesChanged: "unknown", edgesChanged: "unknown" };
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
  const countsUnknown = hasOnlyUnknownCounts(report);
  const header = reportHeader(value, countsUnknown);
  const affected = affectedLines(report);
  const fileRows = report.files.map(fileRow);
  const warningRows = (report.warnings ?? []).map(warningRow);
  const rows = [...DETAILS_HEADER, ...fileRows, ...warningRows];
  const complete = assembleBody(header, affected, rows);
  if (complete.length <= maxLength) return complete;
  return truncatedBody(header, affected, fileRows, warningRows, truncationNotice(options.runUrl), maxLength);
}
