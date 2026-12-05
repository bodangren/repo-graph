// Review C r3: phone-width layout and interaction check for one exported page.
// Usage: bun phone.ts <scratch-root> <html-file> <width> <height>
import { launch, killChrome, Page, RECORDER } from "../review-c-1477a62-tools/cdp";

const S = process.argv[2]!;
const file = process.argv[3]!;
const W = Number(process.argv[4] ?? 360);
const H = Number(process.argv[5] ?? 640);
const port = 9700 + Math.floor(Math.random() * 200);
let fails = 0;
const rec = (label: string, ok: boolean | null, detail: string) => {
  console.log(`${ok === null ? "INFO" : ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
  if (ok === false) fails++;
};
const chrome = await launch(S, port, W, H);
try {
  const page = await Page.open(chrome);
  await page.viewport(W, H, 2, true);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  const ms = await page.navigate("file://" + file);
  const info = await page.eval<any>(`(function(){
    var c = document.getElementById('rg-canvas'), r = c.getBoundingClientRect();
    var h = document.querySelector('header h1').getBoundingClientRect();
    return {
      innerWidth: innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      canvasCssW: r.width, canvasCssH: r.height, bitmapW: c.width, bitmapH: c.height,
      canvasLeft: r.left, canvasRight: r.right,
      h1Right: h.right,
      rendered: document.body.dataset.rendered,
      viewportMeta: (document.querySelector('meta[name=viewport]') || {}).content ?? null,
      mainCols: getComputedStyle(document.querySelector('main')).gridTemplateColumns
    };
  })()`);
  rec("P1 no horizontal overflow", info.docScrollWidth <= info.innerWidth && info.bodyScrollWidth <= info.innerWidth, `device width=${W} layout innerWidth=${info.innerWidth} docScrollWidth=${info.docScrollWidth} bodyScrollWidth=${info.bodyScrollWidth} h1 right=${info.h1Right.toFixed(0)} viewport meta=${JSON.stringify(info.viewportMeta)} (absent means the phone lays out at 980 and scales the page)`);
  rec("P2 canvas fits the layout viewport", info.canvasRight <= info.innerWidth + 0.5 && info.canvasCssW > 0, `canvas css ${info.canvasCssW.toFixed(0)}x${info.canvasCssH.toFixed(0)} at left=${info.canvasLeft.toFixed(0)} right=${info.canvasRight.toFixed(0)} bitmap=${info.bitmapW}x${info.bitmapH} main grid columns=${info.mainCols} (two columns because the 760px media query does not trigger at 980)`);
  rec("P3 render", info.rendered && info.rendered !== "0", `data-rendered=${info.rendered} load=${ms.toFixed(0)}ms console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);

  const n = await page.eval<number>("JSON.parse(document.getElementById('rg-data').textContent).nodes.length");
  const s = await page.eval<any>("window.__summary(100000)");
  const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();var cs=getComputedStyle(c);return {left:r.left,top:r.top,w:r.width,h:r.height,iw:c.width,ih:c.height,bl:parseFloat(cs.borderLeftWidth),bt:parseFloat(cs.borderTopWidth),cw:c.clientWidth,ch:c.clientHeight}})()`);
  const vpos = (ix: number, iy: number) => ({ x: g.left + g.bl + (ix * g.cw) / g.iw, y: g.top + g.bt + (iy * g.ch) / g.ih });
  let hit = 0, tried = 0;
  for (let i = 0; i < Math.min(n, 40); i++) {
    const p = { x: s.fills[i].x * s.t.k + s.t.x, y: s.fills[i].y * s.t.k + s.t.y };
    if (p.x < 0 || p.x > g.iw || p.y < 0 || p.y > g.ih) continue;
    tried++;
    const v = vpos(p.x, p.y);
    await page.click(v.x, v.y);
    const t = await page.eval<string>("document.getElementById('rg-details').textContent");
    const label = await page.eval<string>(`JSON.parse(document.getElementById('rg-data').textContent).nodes[${i}].label`);
    if (t.startsWith(label + " (")) hit++;
  }
  rec("P4 click maps correctly at phone width", tried === 0 ? null : hit === tried, `${hit} of ${tried} sampled drawn nodes selected`);
  rec("P5 fit k on phone", null, `k=${s.t.k.toFixed(3)} drawn radius=${(5 * s.t.k).toFixed(2)} canvas px`);
  await page.screenshot(`${S}/out/phone-${W}x${H}-${file.split("/").pop()}.png`);
} finally {
  killChrome(chrome);
}
console.log("DONE", fails, "FAIL lines");
process.exit(0);
