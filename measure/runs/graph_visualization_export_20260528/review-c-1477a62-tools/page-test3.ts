// Review C Phase 3: page cost at scale (no recorder: the file URL carries #noinst), plus a screenshot.
// Usage: bun page-test3.ts <scratch-root> <html-file>...
import { launch, killChrome, Page } from "./cdp";

const S = process.argv[2]!;
const files = process.argv.slice(3);
const port = 9300 + Math.floor(Math.random() * 400);
const chrome = await launch(S, port, 1280, 800);
try {
  const page = await Page.open(chrome);
  await page.viewport(1280, 800);
  for (const file of files) {
    const t0 = performance.now();
    const ms = await page.navigate("file://" + file + "#noinst");
    const nav = await page.eval<any>(`(function(){var n=performance.getEntriesByType('navigation')[0];return {dcl:n.domContentLoadedEventEnd,load:n.loadEventEnd,rendered:document.body.dataset.rendered,nodes:JSON.parse(document.getElementById('rg-data').textContent).nodes.length,heap:performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):null}})()`);
    // JS cost of one handler call (draw included), averaged
    const cost = await page.eval<any>(`(function(){
      var c=document.getElementById('rg-canvas'), s=document.getElementById('rg-search');
      function time(label, f, reps){ var t=performance.now(); for(var i=0;i<reps;i++) f(i); return +( (performance.now()-t)/reps ).toFixed(2); }
      var r = c.getBoundingClientRect();
      var out = {};
      out.pointermove = time('pm', function(i){ c.dispatchEvent(new PointerEvent('pointermove',{clientX:r.left+100+i,clientY:r.top+100+i,bubbles:true})); }, 20);
      out.wheel = time('wh', function(i){ c.dispatchEvent(new WheelEvent('wheel',{clientX:r.left+300,clientY:r.top+300,deltaY:i%2?100:-100,bubbles:true})); }, 20);
      out.click = time('cl', function(i){ c.dispatchEvent(new MouseEvent('click',{clientX:r.left+200+i,clientY:r.top+200,bubbles:true})); }, 20);
      function type(v){ s.value=v; s.dispatchEvent(new Event('input',{bubbles:true})); }
      out.searchAll = time('s1', function(){ type('node'); }, 3);
      out.searchOne = time('s2', function(){ type('node1'); }, 3);
      out.searchNone = time('s3', function(){ type('zzzqq'); }, 3);
      type('');
      return out; })()`);
    await page.screenshot(`${S}/out/shot-${file.split("/").pop()}-scale.png`);
    console.log(`${file.split("/").pop()}: nodes=${nav.nodes} rendered=${nav.rendered} domContentLoaded=${nav.dcl.toFixed(0)}ms load=${nav.load.toFixed(0)}ms (cdp navigate ${ms.toFixed(0)}ms) heap=${nav.heap}MB | per-event JS cost ms: pointermove=${cost.pointermove} wheel=${cost.wheel} click=${cost.click} search('node')=${cost.searchAll} search('node1')=${cost.searchOne} search(none)=${cost.searchNone} | console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);
  }
} finally {
  killChrome(chrome);
}
process.exit(0);
