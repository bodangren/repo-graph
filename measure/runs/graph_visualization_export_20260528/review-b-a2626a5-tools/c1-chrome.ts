// c1: drive one exported page in headless Chrome: painted pixels, click at the visible node position, clientToCanvas extremes.
// usage: IFRAME_W=1296 bun c1-chrome.ts <dir> <page.html> <label> [extremes]
// The server injects `window.__view = function(){return view;}` into the page script so the probe can read the view state.
// That is the only change to the page and it adds a read accessor.
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const dir = process.argv[2]!;
const page = process.argv[3]!;
const label = process.argv[4] ?? "c1";
const extremes = process.argv[5] === "extremes";
const budget = Number(process.env.BUDGET ?? 0);
const profile = join(SCRATCH, "chrome-profile-" + label);
mkdirSync(profile, { recursive: true });
const reports: unknown[] = [];
const requests: string[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    requests.push(`${req.method} ${url.pathname}`);
    if (url.pathname === "/probe.html") return new Response(probe(), { headers: { "content-type": "text/html" } });
    if (url.pathname === "/report" && req.method === "POST") {
      reports.push(await req.json());
      return new Response("ok");
    }
    if (url.pathname === "/" + page) {
      let text = readFileSync(join(dir, page), "utf8");
      const accessor = " window.__view = function(){ return view; };";
      if (text.includes("var dragMoved = false;")) text = text.replace("var dragMoved = false;", "var dragMoved = false;" + accessor);
      else text = text.replace("var selected = -1, hoverEdge = -1, matches = [];", "var selected = -1, hoverEdge = -1, matches = [];" + accessor);
      return new Response(text, { headers: { "content-type": "text/html" } });
    }
    return new Response("nf", { status: 404 });
  },
});
function probe(): string {
  return `<!DOCTYPE html><html><body><script>
var frame = document.createElement("iframe");
frame.style.width = "${process.env.IFRAME_W ?? "1296"}px"; frame.style.height = "1100px";
frame.onload = function() { (function() {
  var w = frame.contentWindow, d = frame.contentDocument, r = {};
  var canvas = d.getElementById("rg-canvas"), search = d.getElementById("rg-search"), details = d.getElementById("rg-details");
  function painted() { var px = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data, c = 0; for (var i = 3; i < px.length; i += 4) if (px[i] !== 0) c++; return c; }
  var rect = canvas.getBoundingClientRect();
  var data = JSON.parse(d.getElementById("rg-data").textContent);
  r.rect = [rect.width, rect.height, canvas.width, canvas.height];
  r.nodes = data.nodes.length; r.edges = data.edges.length;
  r.rendered = d.body.dataset.rendered;
  r.paintedPixels = painted();
  var v = w.__view(); r.view = { x: v.x, y: v.y, k: v.k };
  var inside = 0;
  for (var n = 0; n < data.nodes.length; n++) { var s = w.worldToScreen(v, data.nodes[n].x, data.nodes[n].y); if (s.x >= 0 && s.x <= canvas.width && s.y >= 0 && s.y <= canvas.height) inside++; }
  r.nodesInsideCanvas = inside;
  // click at the visible position of each node (canvas px scaled to the CSS box)
  var sx = rect.width / canvas.width, sy = rect.height / canvas.height, ok = 0, none = 0, other = 0, tried = Math.min(${process.env.CLICKS ?? "300"}, data.nodes.length);
  for (var i = 0; i < tried; i++) {
    var p = w.worldToScreen(v, data.nodes[i].x, data.nodes[i].y);
    details.textContent = "";
    canvas.dispatchEvent(new w.MouseEvent("click", { clientX: rect.left + p.x * sx, clientY: rect.top + p.y * sy, bubbles: true }));
    var t = details.textContent;
    if (!t) none++; else if (t.indexOf(data.nodes[i].label + " (") === 0) ok++; else other++;
  }
  r.clickAtVisualPosition = { tried: tried, correct: ok, noSelection: none, wrongNode: other, scaleX: sx, scaleY: sy };
  ${extremes ? `
  // clientToCanvas extremes (pure function)
  var f = w.clientToCanvas, ex = {};
  var rects = { zero: { left: 0, top: 0, width: 0, height: 0 }, zeroW: { left: 5, top: 5, width: 0, height: 10 }, nanW: { left: 0, top: 0, width: NaN, height: 10 }, tiny: { left: 0, top: 0, width: 1e-300, height: 1e-300 }, normal: { left: 10, top: 20, width: 600, height: 400 }, huge: { left: 0, top: 0, width: 1e308, height: 1e308 } };
  var inputs = { nan: [NaN, NaN], inf: [Infinity, -Infinity], big: [1e308, 1e308], neg: [-1e308, -1e308], zero: [0, 0], frac: [123.456, 78.9] };
  ex.table = {};
  Object.keys(rects).forEach(function(rk) { Object.keys(inputs).forEach(function(ik) { var o = f(inputs[ik][0], inputs[ik][1], rects[rk], 1200, 800); ex.table[rk + "/" + ik] = [String(o.x), String(o.y)]; }); });
  // real events with extreme values (synthetic: a real mouse never gives these). NaN and Infinity throw in MouseEvent init (double).
  ex.init = {};
  ["NaN", "Infinity"].forEach(function(name) { try { new w.MouseEvent("click", { clientX: Number(name) }); ex.init[name] = "accepted"; } catch (e) { ex.init[name] = String(e).slice(0, 80); } });
  function viewOk() { var vv = w.__view(); return Number.isFinite(vv.x) && Number.isFinite(vv.y) && Number.isFinite(vv.k); }
  ex.viewFiniteBefore = viewOk();
  var before = painted();
  canvas.dispatchEvent(new w.WheelEvent("wheel", { clientX: 1e308, clientY: 1e308, deltaY: -100, bubbles: true }));
  ex.afterHugeWheel = { viewFinite: viewOk(), view: JSON.parse(JSON.stringify(w.__view(), function(k, val) { return typeof val === "number" && !isFinite(val) ? String(val) : val; })), painted: painted(), paintedBefore: before };
  canvas.dispatchEvent(new w.WheelEvent("wheel", { clientX: rect.left + 600, clientY: rect.top + 300, deltaY: -100, bubbles: true }));
  ex.afterNormalWheelAfterHuge = { viewFinite: viewOk(), painted: painted() };
  ex.bodyTextHasNaN = d.body.innerText.indexOf("NaN") !== -1; ex.detailsHasNaN = details.textContent.indexOf("NaN") !== -1;
  r.extremes = ex;` : ""}
  var x = new XMLHttpRequest(); x.open("POST", "/report", false); x.send(JSON.stringify(r));
  document.body.setAttribute("data-done", "1");
})(); };
frame.src = "/${page}";
document.body.appendChild(frame);
</script></body></html>`;
}
const proc = Bun.spawn(
  ["google-chrome", "--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1", ...(budget ? [`--virtual-time-budget=${budget}`] : []), "--dump-dom", `http://127.0.0.1:${server.port}/probe.html`],
  { cwd: SCRATCH, stdout: "pipe", stderr: "pipe", killSignal: "SIGKILL" },
);
const timer = setTimeout(() => proc.kill("SIGKILL"), 110000);
const [dom, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
await proc.exited;
clearTimeout(timer);
server.stop(true);
const out = { label, page, done: dom.includes('data-done="1"'), requests, reports, stderrTail: err.split("\n").filter((l) => /CONSOLE|Uncaught|RangeError/i.test(l)).slice(0, 5) };
writeFileSync(join(SCRATCH, `c1-${label}.json`), JSON.stringify(out));
console.log(JSON.stringify(out));
