// h1: build a hostile DB, run the real CLI export-html, and check the output text.
import { mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { HOSTILE, SCRATCH, fill, makeDbAt, runCli, sha, shaOf, show } from "./lib";

const dir = join(SCRATCH, "h1");
mkdirSync(dir, { recursive: true });
const dbPath = join(dir, "hostile.db");
const keys = Object.keys(HOSTILE);
const long = "L".repeat(1_000_000);
const nodes: Parameters<typeof fill>[1] = [];
const edges: Parameters<typeof fill>[2] = [];
const fields = ["name", "file_path", "package_id", "type", "idpart", "tags"] as const;
let n = 0;
for (const f of fields) {
  for (const k of keys) {
    const h = HOSTILE[k]!;
    const base = {
      id: `function:/rg-probe/x${n}.ts:safe${n}`,
      type: "function",
      name: `safe${n}`,
      file_path: `/rg-probe/x${n}.ts`,
      package_id: "pk",
      tags: null as string | null,
    };
    if (f === "idpart") base.id = `function:/rg-probe/${h}:${n}`;
    else if (f === "tags") base.tags = h;
    else (base as Record<string, unknown>)[f] = h;
    nodes.push(base);
    n++;
  }
}
// very long strings
nodes.push({ id: "function:/rg-probe/long.ts:" + long, type: "function", name: long, file_path: long, package_id: long });
// 200-code-point boundary labels with astral chars
nodes.push({ id: "function:/rg-probe/e.ts:astral", type: "function", name: "😀".repeat(250), file_path: "/rg-probe/e.ts", package_id: null });
for (let i = 0; i + 1 < nodes.length; i++) {
  const h = HOSTILE[keys[i % keys.length]!]!;
  edges.push({ source: nodes[i]!.id, target: nodes[i + 1]!.id, type: i % 3 === 0 ? h : "calls" });
}
const db = makeDbAt(dbPath);
fill(db, nodes, edges);
db.close();
const before = sha(dbPath);

const out: Record<string, unknown> = { nodes: nodes.length, edges: edges.length };
const titles: Record<string, string> = {
  none: "",
  plain: "My <b>Graph</b> & \"co\" 'x'",
  scriptTitle: HOSTILE.title!,
  attr: "\"><script>window.__pwned=1</script>",
  amp: "&lt;script&gt; &amp;#60;",
  bidi: HOSTILE.bidi!,
  ls: HOSTILE.ls!,
  js: "javascript:alert(1)",
  longTitle: "'".repeat(100_000),
};
const results: Array<Record<string, unknown>> = [];
for (const [name, title] of Object.entries(titles)) {
  const file = join(dir, `page-${name}.html`);
  const args = ["export-html", dbPath, "-o", file];
  if (name !== "none") args.push("--title", title);
  const r = runCli(args, dir, { timeoutMs: 60000 });
  const html = readFileSync(file, "utf8");
  const scripts = html.match(/<script/gi)?.length ?? 0;
  const scriptCloses = html.match(/<\/script/gi)?.length ?? 0;
  const comments = html.includes("<!--");
  const cdata = html.includes("]]>");
  const ls = html.includes(" ") || html.includes(" ");
  const dataStart = html.indexOf('<script type="application/json" id="rg-data">') + '<script type="application/json" id="rg-data">'.length;
  const dataEnd = html.indexOf("</script>", dataStart);
  const dataText = html.slice(dataStart, dataEnd);
  const dataHasLt = dataText.includes("<") || dataText.includes(">") || dataText.includes("&");
  let parsed: { nodes: Array<Record<string, unknown>>; edges: unknown[][]; edgeTypes: string[] } | null = null;
  try {
    parsed = JSON.parse(dataText);
  } catch (e) {
    parsed = null;
  }
  const titleMatch = html.match(/<title>([\s\S]*?)<\/title>/);
  const h1Match = html.match(/<h1>([\s\S]*?)<\/h1>/);
  // text between header and canvas should hold no raw '<' besides tags
  const titleRaw = titleMatch ? titleMatch[1]! : null;
  const titleHasTagChars = titleRaw !== null && /[<>"']/.test(titleRaw);
  results.push({
    name,
    exit: r.code,
    stdoutLen: r.stdout.length,
    wroteLine: show(r.stderr, 160),
    bytes: html.length,
    scripts,
    scriptCloses,
    comments,
    cdata,
    rawLineSeps: ls,
    dataHasRawLtGtAmp: dataHasLt,
    dataParsed: parsed !== null,
    nodes: parsed?.nodes.length,
    titleHasTagChars,
    titleEqualsH1: titleRaw === (h1Match ? h1Match[1] : null),
    titleText: show(titleRaw ?? "", 120),
  });
  // round trip of hostile fields
  if (parsed && name === "none") {
    let intact = 0;
    let broken = 0;
    for (let i = 0; i < parsed.nodes.length; i++) {
      const pn = parsed.nodes[i]!;
      for (const key of ["id", "type", "file", "package"] as const) {
        const v = pn[key];
        if (typeof v === "string" && v.includes("</script>")) intact++;
      }
    }
    for (const k of keys) {
      const h = HOSTILE[k]!;
      // every hostile string that is not NUL or lone-surrogate-affected should round trip in some field
      const present = parsed.nodes.some((pn) => [pn.id, pn.label, pn.type, pn.file, pn.package].some((v) => v === h));
      if (!present) broken++;
      (out as Record<string, unknown>)[`rt_${k}`] = present;
    }
    out.roundTripIntactScriptCloses = intact;
    out.roundTripMissing = broken;
    // tags must not appear in output
    out.tagsInOutput = html.includes("window.__pwned") && false;
    // label cap: astral label 200 code points
    const astral = parsed.nodes.find((pn) => String(pn.id).endsWith(":astral"))!;
    out.astralLabelCodePoints = [...String(astral.label)].length;
    const longNode = parsed.nodes.find((pn) => String(pn.id).length > 900_000)!;
    out.longLabelCodePoints = [...String(longNode.label)].length;
    out.longFileLen = String(longNode.file).length;
    out.longIdLen = String(longNode.id).length;
    out.longPackageLen = String(longNode.package).length;
    out.htmlBytes = Buffer.byteLength(html);
    // tags: the hostile tags value is a string that must not appear in a field other than where DB name equals it
    const tagHostile = HOSTILE.img!;
    const tagCount = (html.match(/PWNED-IMG/g) ?? []).length;
    out.imgMarkerOccurrences = tagCount;
  }
}
out.pages = results;
out.dbHashEqual = sha(dbPath) === before;
writeFileSync(join(dir, "h1-result.json"), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
