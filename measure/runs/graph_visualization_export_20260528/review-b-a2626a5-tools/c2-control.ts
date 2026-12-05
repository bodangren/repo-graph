// c2: positive control. Copy an exported page and make the legend unsafe (type text into style and innerHTML).
// usage: bun c2-control.ts <in page> <out page>
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { dirname } from "path";

const [src, dst] = process.argv.slice(2) as [string, string];
let html = readFileSync(src, "utf8");
const a = 'swatch.style.backgroundColor = item.color;';
const b = 'label.textContent = item.type + " (" + item.count + ") ";';
if (!html.includes(a) || !html.includes(b)) throw new Error("anchor missing");
html = html.replace(a, 'swatch.setAttribute("style", "background:" + item.type);');
html = html.replace(b, 'label.innerHTML = item.type + " (" + item.count + ") ";');
mkdirSync(dirname(dst), { recursive: true });
writeFileSync(dst, html);
console.log("wrote", dst, html.length);
