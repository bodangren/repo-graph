// Review C Phase 3: control run (root cause of the click miss), selection after a drag, offline load.
// The export file is unmodified; the control sets inline CSS on the canvas inside the page at run time.
// Usage: bun page-test5.ts <scratch-root> <html-file>
import { launch, killChrome, Page, RECORDER } from "./cdp";

const S = process.argv[2]!;
const file = process.argv[3]!;
const port = 9300 + Math.floor(Math.random() * 400);
const chrome = await launch(S, port, 1600, 1000);
const out = (s: string) => console.log(s);
try {
  const page = await Page.open(chrome);
  await page.viewport(1600, 1000);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  await page.send("Network.emulateNetworkConditions", { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await page.navigate("file://" + file);
  out(`OFFLINE load: rendered=${await page.eval("document.body.dataset.rendered")} requests other than file://=${page.requests.filter((u) => !u.startsWith("file://")).length} console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);
  const data = await page.eval<any>("JSON.parse(document.getElementById('rg-data').textContent)");
  const n = data.nodes.length;

  async function classify(label: string) {
    const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();var cs=getComputedStyle(c);return {left:r.left,top:r.top,w:r.width,h:r.height,iw:c.width,ih:c.height,bl:parseFloat(cs.borderLeftWidth),bt:parseFloat(cs.borderTopWidth),cw:c.clientWidth,ch:c.clientHeight}})()`);
    const s0 = await page.eval<any>("window.__summary()");
    let right = 0, wrong = 0, none = 0;
    for (let i = 0; i < n; i++) {
      const ix = s0.fills[i].x * s0.t.k + s0.t.x, iy = s0.fills[i].y * s0.t.k + s0.t.y;
      const vx = g.left + g.bl + (ix * g.cw) / g.iw, vy = g.top + g.bt + (iy * g.ch) / g.ih;
      await page.click(vx, vy);
      const text = await page.eval<string>("document.getElementById('rg-details').textContent");
      if (text.startsWith(data.nodes[i].label + " (")) right++;
      else if (text) wrong++;
      else none++;
      await page.eval("document.getElementById('rg-details').textContent=''");
    }
    out(`${label}: canvas css content=${g.cw}x${g.ch} internal=${g.iw}x${g.ih}; click on each drawn node centre: right=${right} wrong-node=${wrong} nothing=${none} of ${n}`);
  }
  await classify("AS EXPORTED (1600x1000 viewport)");
  // control: make the CSS box exactly the canvas pixel size (no border, content-box)
  await page.eval("(function(){var c=document.getElementById('rg-canvas');c.style.boxSizing='content-box';c.style.border='0';c.style.width='1200px';c.style.height='800px';c.style.minHeight='0';})()");
  await classify("CONTROL (inline CSS makes the canvas 1200x800 css px)");

  // selection after a drag, as exported
  await page.navigate("file://" + file);
  const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();return {left:r.left,top:r.top,w:r.width,h:r.height}})()`);
  const s0 = await page.eval<any>("window.__summary()");
  const ix = s0.fills[0].x * s0.t.k + s0.t.x, iy = s0.fills[0].y * s0.t.k + s0.t.y;
  await page.click(g.left + ix, g.top + iy); // the handler's own coordinate frame, to get a selection
  const before = await page.eval<string>("document.getElementById('rg-details').textContent");
  const sx = g.left + 50, sy = g.top + 50;
  await page.mouse("mouseMoved", sx, sy);
  await page.mouse("mousePressed", sx, sy);
  for (let k = 1; k <= 5; k++) await page.mouse("mouseMoved", sx + k * 20, sy + k * 10, { buttons: 1 });
  await page.mouse("mouseReleased", sx + 100, sy + 50);
  const after = await page.eval<string>("document.getElementById('rg-details').textContent");
  out(`DRAG after select: details before=${JSON.stringify(before)} after a pan drag over empty canvas=${JSON.stringify(after)} (selection ${after === "" ? "is cleared by the click that ends the drag" : "kept"})`);
  // hover over an edge while a node is selected: details switch to the edge text
} finally {
  killChrome(chrome);
}
process.exit(0);
