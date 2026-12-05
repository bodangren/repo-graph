// Review C Phase 3: viewport sizes, click classification (right node / wrong node / nothing), touch, pinch.
// Usage: bun page-test2.ts <scratch-root> <html-file>
import { launch, killChrome, Page, RECORDER } from "./cdp";

const S = process.argv[2]!;
const file = process.argv[3]!;
const port = 9300 + Math.floor(Math.random() * 400);
const chrome = await launch(S, port, 1280, 800);
const out = (s: string) => console.log(s);
try {
  const page = await Page.open(chrome);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  const sizes: Array<[number, number, number, boolean]> = [
    [1280, 800, 1, false],
    [1496, 1000, 1, false],
    [1920, 1080, 1, false],
    [1000, 700, 1, false],
    [800, 600, 1, false],
    [375, 667, 2, true],
    [1280, 800, 2, false],
  ];
  for (const [vw, vh, dpr, mobile] of sizes) {
    await page.viewport(vw, vh, dpr, mobile);
    await page.navigate("file://" + file);
    const data = await page.eval<any>("JSON.parse(document.getElementById('rg-data').textContent)");
    const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();return {left:r.left,top:r.top,w:r.width,h:r.height,iw:c.width,ih:c.height,sx:innerWidth<document.documentElement.scrollWidth}})()`);
    const s0 = await page.eval<any>("window.__summary()");
    const n = data.nodes.length;
    const internal = (i: number) => ({ x: s0.fills[i].x * s0.t.k + s0.t.x, y: s0.fills[i].y * s0.t.k + s0.t.y });
    const vp = (p: { x: number; y: number }) => ({ x: g.left + 1 + (p.x * (g.w - 2)) / g.iw, y: g.top + 1 + (p.y * (g.h - 2)) / g.ih });
    let right = 0, wrong = 0, none = 0;
    for (let i = 0; i < n; i++) {
      const v = vp(internal(i));
      // skip clicks that fall outside the viewport (mobile): count separately
      await page.click(v.x, v.y);
      const text = await page.eval<string>("document.getElementById('rg-details').textContent");
      const hit = text.startsWith(data.nodes[i].label + " (");
      if (hit) right++;
      else if (text) wrong++;
      else none++;
      await page.eval("document.getElementById('rg-details').textContent=''");
    }
    const nodeCssRadius = (5 * s0.t.k * (g.w - 2)) / g.iw;
    const hitCssRadius = 10; // handler hit radius: 10 canvas px in the handler's own units
    out(`viewport ${vw}x${vh} dpr=${dpr} mobile=${mobile}: canvas css=${g.w.toFixed(0)}x${g.h.toFixed(0)} internal=${g.iw}x${g.ih} scale=(${((g.w - 2) / g.iw).toFixed(2)}, ${((g.h - 2) / g.ih).toFixed(2)}) | click on each drawn node centre: right=${right} wrong-node=${wrong} nothing=${none} of ${n} | hscroll=${g.sx} | drawn node radius=${nodeCssRadius.toFixed(1)}css px, hit radius=${hitCssRadius}px`);
    await page.screenshot(`${S}/out/shot-vp-${vw}x${vh}-dpr${dpr}.png`);
  }

  // Touch: tap, drag, pinch on the 1280x800 page
  await page.viewport(1280, 800, 1, false);
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.navigate("file://" + file);
  const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();return {left:r.left,top:r.top,w:r.width,h:r.height}})()`);
  const sa = await page.eval<any>("window.__summary()");
  const cx = g.left + g.w / 2, cy = g.top + g.h / 2;
  const touch = (type: string, pts: Array<{ x: number; y: number; id: number }>) =>
    page.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map((p) => ({ x: p.x, y: p.y, id: p.id })) });
  // one-finger drag
  await touch("touchStart", [{ x: cx, y: cy, id: 1 }]);
  for (let k = 1; k <= 8; k++) await touch("touchMove", [{ x: cx + k * 10, y: cy + k * 5, id: 1 }]);
  await touch("touchEnd", []);
  const sb = await page.eval<any>("window.__summary()");
  out(`touch one-finger drag (80,40): view translate (${sa.t.x.toFixed(1)}, ${sa.t.y.toFixed(1)}) -> (${sb.t.x.toFixed(1)}, ${sb.t.y.toFixed(1)}), k ${sa.t.k.toFixed(3)} -> ${sb.t.k.toFixed(3)}`);
  // pinch out: two fingers moving apart
  await touch("touchStart", [{ x: cx - 30, y: cy, id: 1 }, { x: cx + 30, y: cy, id: 2 }]);
  for (let k = 1; k <= 8; k++) await touch("touchMove", [{ x: cx - 30 - k * 15, y: cy, id: 1 }, { x: cx + 30 + k * 15, y: cy, id: 2 }]);
  await touch("touchEnd", []);
  const sc = await page.eval<any>("window.__summary()");
  out(`touch pinch out (fingers 60 -> 300 px apart): k ${sb.t.k.toFixed(3)} -> ${sc.t.k.toFixed(3)}; translate (${sb.t.x.toFixed(1)}, ${sb.t.y.toFixed(1)}) -> (${sc.t.x.toFixed(1)}, ${sc.t.y.toFixed(1)})`);
  const touchAction = await page.eval<string>("getComputedStyle(document.getElementById('rg-canvas')).touchAction");
  out(`canvas touch-action=${touchAction}`);
  // tap a node
  const ni = 0;
  const pa = { x: sc.fills[ni].x * sc.t.k + sc.t.x, y: sc.fills[ni].y * sc.t.k + sc.t.y };
  const v = { x: g.left + 1 + (pa.x * (g.w - 2)) / 1200, y: g.top + 1 + (pa.y * (g.h - 2)) / 800 };
  await touch("touchStart", [{ x: v.x, y: v.y, id: 1 }]);
  await touch("touchEnd", []);
  out(`touch tap on a drawn node: details=${JSON.stringify(await page.eval("document.getElementById('rg-details').textContent"))}`);
  out(`console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);
} finally {
  killChrome(chrome);
}
process.exit(0);
