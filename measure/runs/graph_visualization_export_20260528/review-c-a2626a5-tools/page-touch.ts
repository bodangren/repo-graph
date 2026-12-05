// Review C r2 (a2626a5): touch tap on every drawn node, one-finger pan, pinch, on a fresh load.
// Usage: bun page-touch.ts <scratch-root> <html-file>
import { launch, killChrome, Page, RECORDER } from "../review-c-1477a62-tools/cdp";

const S = process.argv[2]!;
const file = process.argv[3]!;
const port = 9300 + Math.floor(Math.random() * 400);
const chrome = await launch(S, port, 1280, 800);
try {
  const page = await Page.open(chrome);
  await page.viewport(1280, 800, 1, false);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.navigate("file://" + file);
  const data = await page.eval<any>("JSON.parse(document.getElementById('rg-data').textContent)");
  const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();var cs=getComputedStyle(c);return {left:r.left,top:r.top,cw:c.clientWidth,ch:c.clientHeight,bl:parseFloat(cs.borderLeftWidth),bt:parseFloat(cs.borderTopWidth),iw:c.width,ih:c.height}})()`);
  const s0 = await page.eval<any>("window.__summary()");
  const touch = (type: string, pts: Array<{ x: number; y: number; id: number }>) =>
    page.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
  const vp = (i: number) => ({
    x: g.left + g.bl + ((s0.fills[i].x * s0.t.k + s0.t.x) * g.cw) / g.iw,
    y: g.top + g.bt + ((s0.fills[i].y * s0.t.k + s0.t.y) * g.ch) / g.ih,
  });
  let ok = 0;
  for (let i = 0; i < data.nodes.length; i++) {
    const v = vp(i);
    await touch("touchStart", [{ x: v.x, y: v.y, id: 1 }]);
    await touch("touchEnd", []);
    const t = await page.eval<string>("document.getElementById('rg-details').textContent");
    if (t.startsWith(data.nodes[i].label + " (")) ok++;
    await page.eval("document.getElementById('rg-details').textContent=''");
  }
  console.log(`touch tap at the centre of each drawn node: ${ok} of ${data.nodes.length} selected`);
  const cx = g.left + g.cw / 2, cy = g.top + g.ch / 2;
  const sa = await page.eval<any>("window.__summary()");
  await touch("touchStart", [{ x: cx, y: cy, id: 1 }]);
  for (let k = 1; k <= 8; k++) await touch("touchMove", [{ x: cx + k * 10, y: cy + k * 5, id: 1 }]);
  await touch("touchEnd", []);
  const sb = await page.eval<any>("window.__summary()");
  console.log(`touch one-finger drag (80, 40) css px: view translate (${sa.t.x.toFixed(1)}, ${sa.t.y.toFixed(1)}) -> (${sb.t.x.toFixed(1)}, ${sb.t.y.toFixed(1)}) = (${(sb.t.x - sa.t.x).toFixed(1)}, ${(sb.t.y - sa.t.y).toFixed(1)}) bitmap px, k ${sa.t.k.toFixed(3)} -> ${sb.t.k.toFixed(3)}`);
  await touch("touchStart", [{ x: cx - 30, y: cy, id: 1 }, { x: cx + 30, y: cy, id: 2 }]);
  for (let k = 1; k <= 8; k++) await touch("touchMove", [{ x: cx - 30 - k * 15, y: cy, id: 1 }, { x: cx + 30 + k * 15, y: cy, id: 2 }]);
  await touch("touchEnd", []);
  const sc = await page.eval<any>("window.__summary()");
  console.log(`touch pinch (fingers 60 -> 300 px apart): k ${sb.t.k.toFixed(3)} -> ${sc.t.k.toFixed(3)} (unchanged = no pinch zoom)`);
  console.log(`console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);
} finally {
  killChrome(chrome);
}
process.exit(0);
