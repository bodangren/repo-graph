// Review A r2: control page. It copies an exported page into scratch and replaces only the x and y
// values in the data block with the 1477a62 computeLayout result (which does not diverge).
// The renderer script stays the a2626a5 CLIENT_LOGIC + CLIENT_BOOT, so the page isolates the pointer fix.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch";
const OLD = (await import(join(S, "review-a-1477a62/copy/graphing-tools/export-layout.ts"))).computeLayout;
const src = process.argv[2]!;
const html = readFileSync(src, "utf8");
const m = /(id="rg-data">)([^<]*)(<\/script>)/.exec(html)!;
const data = JSON.parse(m[2]!);
const lay = OLD(data.nodes.length, data.edges.map((e: number[]) => [e[0], e[1]]));
data.nodes.forEach((n: { x: number; y: number }, i: number) => { n.x = lay.x[i]; n.y = lay.y[i]; });
const block = JSON.stringify(data).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026")
  .replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
const out = join(S, "review-a-a2626a5", "control-" + src.split("/").pop());
writeFileSync(out, html.slice(0, m.index) + m[1] + block + m[3] + html.slice(m.index + m[0].length));
console.log(out);
