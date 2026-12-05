// Review C Phase 3: edge pages (empty, one node, long labels, long title), frame time at scale.
// Usage: bun page-test4.ts <scratch-root> <empty.html> <one.html> <long.html> <longtitle.html> <synth-10k.html>
import { launch, killChrome, Page, RECORDER } from "./cdp";

const S = process.argv[2]!;
const [emptyF, oneF, longF, titleF, bigF] = process.argv.slice(3) as string[];
const port = 9300 + Math.floor(Math.random() * 400);
const chrome = await launch(S, port, 1280, 800);
const out = (s: string) => console.log(s);
try {
  const page = await Page.open(chrome);
  await page.viewport(1280, 800);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });

  // empty
  await page.navigate("file://" + emptyF!);
  out(`EMPTY: rendered=${await page.eval("document.body.dataset.rendered")} details=${JSON.stringify(await page.eval("document.getElementById('rg-details').textContent"))} legend=${JSON.stringify(await page.eval("document.getElementById('rg-legend').textContent"))} bodyText=${JSON.stringify(await page.eval("document.body.innerText.replace(/\\s+/g,' ').trim()"))} drawn nodes=${(await page.eval<any>("window.__summary(0)")).fills} exceptions=${JSON.stringify(page.exceptions)}`);
  await page.screenshot(`${S}/out/shot-empty.png`);

  // one node
  await page.navigate("file://" + oneF!);
  const g = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();return {left:r.left,top:r.top,w:r.width,h:r.height}})()`);
  const s = await page.eval<any>("window.__summary()");
  const ix = s.fills[0].x * s.t.k + s.t.x, iy = s.fills[0].y * s.t.k + s.t.y;
  const vx = g.left + 1 + (ix * (g.w - 2)) / 1200, vy = g.top + 1 + (iy * (g.h - 2)) / 800;
  await page.click(vx, vy);
  const d1 = await page.eval<string>("document.getElementById('rg-details').textContent");
  await page.click(g.left + ix, g.top + iy);
  const d2 = await page.eval<string>("document.getElementById('rg-details').textContent");
  out(`ONE NODE: rendered=${await page.eval("document.body.dataset.rendered")} k=${s.t.k} node at canvas (${ix.toFixed(0)}, ${iy.toFixed(0)}) = canvas centre; click where drawn -> ${JSON.stringify(d1)}; click at handler coordinates -> ${JSON.stringify(d2)}; legend=${JSON.stringify(await page.eval("document.getElementById('rg-legend').textContent"))} node radius=${(5 * s.t.k).toFixed(0)} canvas px`);
  await page.screenshot(`${S}/out/shot-one.png`);

  // long labels
  await page.navigate("file://" + longF!);
  const data = await page.eval<any>("JSON.parse(document.getElementById('rg-data').textContent)");
  let li = 0;
  for (let i = 0; i < data.nodes.length; i++) if (data.nodes[i].label.length > data.nodes[li].label.length) li = i;
  const g2 = await page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();return {left:r.left,top:r.top,w:r.width,h:r.height}})()`);
  const s2 = await page.eval<any>("window.__summary()");
  const jx = s2.fills[li].x * s2.t.k + s2.t.x, jy = s2.fills[li].y * s2.t.k + s2.t.y;
  await page.click(g2.left + jx, g2.top + jy);
  const m = await page.eval<any>(`(function(){var d=document.getElementById('rg-details'),r=d.getBoundingClientRect(),a=d.parentElement.getBoundingClientRect();return {text:d.textContent.length,w:r.width,asideW:a.width,right:r.right,vw:innerWidth,sw:d.scrollWidth,cw:d.clientWidth,h:r.height,hscroll:document.documentElement.scrollWidth>innerWidth}})()`);
  out(`LONG LABEL: label length=${data.nodes[li].label.length} code points (cap 200) details length=${m.text} panel width=${m.w.toFixed(0)} aside width=${m.asideW.toFixed(0)} panel right=${m.right.toFixed(0)} / viewport ${m.vw}; scrollWidth=${m.sw} clientWidth=${m.cw}; panel height=${m.h.toFixed(0)}; page hscroll=${m.hscroll}`);
  await page.screenshot(`${S}/out/shot-longlabel.png`);

  // long title
  await page.navigate("file://" + titleF!);
  const t = await page.eval<any>(`(function(){var h=document.querySelector('h1'),r=h.getBoundingClientRect();return {title:document.title.length,h1:h.textContent.length,right:r.right,vw:innerWidth,sw:document.documentElement.scrollWidth,wrap:getComputedStyle(h).overflowWrap}})()`);
  out(`LONG TITLE (400 chars, no spaces): <title> length=${t.title} h1 length=${t.h1} h1 right edge=${t.right.toFixed(0)} viewport=${t.vw} document scrollWidth=${t.sw} overflow-wrap=${t.wrap} -> horizontal overflow=${t.sw > t.vw}`);
  await page.screenshot(`${S}/out/shot-longtitle.png`);

  // frame time at 10k: drive pointermove through CDP and measure rAF intervals
  await page.navigate("file://" + bigF! + "#noinst");
  const ft = await page.eval<any>(`new Promise(function(resolve){
    var c=document.getElementById('rg-canvas'), r=c.getBoundingClientRect(), times=[], i=0, last=performance.now();
    function step(){
      var now=performance.now(); times.push(now-last); last=now;
      if (i++ < 40) { c.dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+100+i*5,clientY:r.top+200,bubbles:true})); requestAnimationFrame(step); }
      else { times.shift(); times.sort(function(a,b){return a-b;}); resolve({median:times[Math.floor(times.length/2)],p95:times[Math.floor(times.length*0.95)],max:times[times.length-1],n:times.length}); }
    }
    requestAnimationFrame(step);
  })`);
  out(`10k FRAME TIME (pointermove then next animation frame, headless Chrome, software raster possible): median=${ft.median.toFixed(1)}ms p95=${ft.p95.toFixed(1)}ms max=${ft.max.toFixed(1)}ms over ${ft.n} frames`);
} finally {
  killChrome(chrome);
}
process.exit(0);
