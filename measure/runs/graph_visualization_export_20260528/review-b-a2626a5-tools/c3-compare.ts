// c3: byte-compare the old (1477a62) and new (a2626a5) HTML for the hostile DB, apart from the layout coordinates.
// usage: bun c3-compare.ts <hostile.db> <outdir>
// Old files: scratch only, from `git show 1477a62:graphing-tools/<f>` (written by l3-old-vs-new.ts into <outdir>/old).
import { Database } from "bun:sqlite";
import { writeFileSync } from "fs";
import { join } from "path";
import { createHash } from "crypto";
import { selectExportGraph } from "/home/daniebo/Desktop/repo-graph/graphing-tools/export-filter";

const [dbPath, outDir] = process.argv.slice(2) as [string, string];
const REPO = "/home/daniebo/Desktop/repo-graph";
const oldMod = (await import(join(outDir, "old/graphing-tools/export-html.ts"))) as { exportHtml: (g: unknown, o?: unknown) => string };
const newMod = (await import(join(REPO, "graphing-tools/export-html.ts"))) as { exportHtml: (g: unknown, o?: unknown) => string };
const db = new Database(dbPath, { readonly: true });
const sel = selectExportGraph(db, {} as never);
db.close();
if (sel.kind !== "ok") throw new Error("selection kind " + sel.kind);
const titles = ["", "My <b>Graph</b> & \"co\" 'x'", "</title><script>window.__pwned=1</script>", "a b c"];
const sha = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
const res: Array<Record<string, unknown>> = [];
for (const title of titles) {
  const o = oldMod.exportHtml(sel.graph, title ? { title } : {});
  const n = newMod.exportHtml(sel.graph, title ? { title } : {});
  const norm = (h: string) => h.replace(/"x":-?[0-9.e+-]+,"y":-?[0-9.e+-]+/g, '"x":X,"y":Y');
  const cut = (h: string) => {
    const start = h.indexOf('<script type="application/json" id="rg-data">');
    const end = h.indexOf("</script>", start);
    return { before: h.slice(0, start), data: h.slice(start, end + 9), after: h.slice(end + 9) };
  };
  const co = cut(o), cn = cut(n);
  const dataEqual = norm(co.data) === norm(cn.data);
  const beforeEqual = co.before === cn.before;
  // The client script differs by design (the delta). The document shell (before the data block) must be identical.
  const oldCoords = [...co.data.matchAll(/"x":(-?[0-9.e+-]+),"y":(-?[0-9.e+-]+)/g)].length;
  const newCoords = [...cn.data.matchAll(/"x":(-?[0-9.e+-]+),"y":(-?[0-9.e+-]+)/g)].length;
  res.push({
    title: title.slice(0, 20), dataEqualModuloXY: dataEqual, shellBeforeDataEqual: beforeEqual, oldCoordPairs: oldCoords, newCoordPairs: newCoords,
    oldDataSha: sha(norm(co.data)), newDataSha: sha(norm(cn.data)), oldBytes: o.length, newBytes: n.length,
    rawLtInNewData: /[<>&]/.test(cn.data.slice(cn.data.indexOf(">") + 1, cn.data.length - 9)),
  });
}
console.log(JSON.stringify({ nodes: sel.graph.nodes.length, edges: sel.graph.edges.length, res }, null, 1));
writeFileSync(join(outDir, "c3-result.json"), JSON.stringify(res));
