// Review B probe 3: CommonMark-faithful rendering risks.
// Implements CommonMark rules: line-ending normalization (CR, CRLF -> LF),
// then code-span tokenisation (opening backtick run, closer of EQUAL length;
// backslash has no special meaning inside a code span), per spec section 6.1.

function normalizeLineEndings(s: string): string {
  return s.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

/** Split text into segments: {code, text} where code=true is inside a code span. */
function codeSpans(normalized: string): Array<{ code: boolean; text: string }> {
  const out: Array<{ code: boolean; text: string }> = [];
  let plain = "";
  let i = 0;
  while (i < normalized.length) {
    if (normalized[i] === "`") {
      let open = 0;
      while (normalized[i + open] === "`") open++;
      // search for a run of exactly `open` backticks
      let j = i + open;
      let close = -1;
      while (j < normalized.length) {
        if (normalized[j] === "`") {
          let run = 0;
          while (normalized[j + run] === "`") run++;
          if (run === open) { close = j; break; }
          j += run;
        } else j++;
      }
      if (close === -1) {
        plain += normalized.slice(i);
        break;
      }
      if (plain) { out.push({ code: false, text: plain }); plain = ""; }
      out.push({ code: true, text: normalized.slice(i + open, close) });
      i = close + open;
    } else {
      plain += normalized[i];
      i++;
    }
  }
  if (plain) out.push({ code: false, text: plain });
  return out;
}

function showLine(label: string, raw: string): void {
  const normalized = normalizeLineEndings(raw);
  const blockLines = normalized.split("\n");
  console.log(`\n--- ${label} ---`);
  console.log("raw:", JSON.stringify(raw));
  if (blockLines.length > 1) {
    console.log("BLOCK SPLIT into", blockLines.length, "lines by CR normalization:");
    blockLines.forEach((b, idx) => console.log(`  block[${idx}]: ${JSON.stringify(b)}`));
  }
  for (const [idx, line] of blockLines.entries()) {
    const segs = codeSpans(line);
    const outside = segs.filter((s) => !s.code && s.text.trim().length > 0);
    console.log(`  line[${idx}] segments:`, JSON.stringify(segs));
    if (outside.length > 0) {
      console.log(`  line[${idx}] LIVE MARKDOWN outside code span:`, JSON.stringify(outside.map((s) => s.text)));
    }
  }
}

// Rows exactly as buildImpactReport emitted them (probe 1 output).
showLine("backtick path row", "| `\\`@evil-org/ping.ts` | modified | 1 added, 0 removed, 0 changed | 0 added, 0 removed |");
showLine("backtick HTML row", "| `\\`<!--hidden.ts` | modified | 1 added, 0 removed, 0 changed | 0 added, 0 removed |");
showLine("affected backtick bullet", "- `\\`@victim-team/dep.ts`");
showLine("lone CR path row", "| `a\rb.ts` | modified | 1 added, 0 removed, 0 changed | 0 added, 0 removed |");
showLine("pipe row (table cell escape)", "| `a\\|b.ts` | modified | n/a | n/a |");
showLine("newline path row", "| `a b.ts` | modified | n/a | n/a |");

// Forged marker line: hostile path whose lone CR puts the marker at line start.
const { buildImpactReport } = await import(
  "/home/daniebo/Desktop/repo-graph/graphing-tools/action-report.ts"
);
const forged = buildImpactReport({
  ref: "abc",
  committed: false,
  files: [{ path: "\r<!-- repo-graph-impact -->", gitStatus: "M", status: "modified", nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } }],
  unknown: 0,
  ignored: 0,
  totals: { nodes: { added: 1, removed: 0, changed: 0 }, edges: { added: 0, removed: 0 } },
  warnings: [],
});
console.log("\n=== forged marker probe (path with CR + marker text) ===");
forged.split("\n").forEach((l, i) => console.log(`raw L${i}: ${JSON.stringify(l)}`));
const normLines = normalizeLineEndings(forged).split("\n");
console.log("after CommonMark line normalization, lines that START with the marker:");
normLines.forEach((l, i) => { if (l.startsWith("<!-- repo-graph-impact -->")) console.log(`  norm L${i}: ${JSON.stringify(l)}`); });
console.log("body raw still starts with marker (prefix upsert rule):", forged.startsWith("<!-- repo-graph-impact -->"));
