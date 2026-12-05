// h8: client interaction cost in headless Chrome (search that matches many labels, pointermove, wheel) on one exported page.
// usage: bun h8-perf.ts <dir> <page.html> <label>
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const dir = process.argv[2]!;
const page = process.argv[3]!;
const label = process.argv[4] ?? "perf";
const profile = join(SCRATCH, "chrome-profile-" + label);
mkdirSync(profile, { recursive: true });
const reports: unknown[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/probe.html") return new Response(probe(), { headers: { "content-type": "text/html" } });
    if (url.pathname === "/report" && req.method === "POST") {
      reports.push(await req.json());
      return new Response("ok");
    }
    if (url.pathname === "/" + page) return new Response(readFileSync(join(dir, page)), { headers: { "content-type": "text/html" } });
    return new Response("nf", { status: 404 });
  },
});
function probe(): string {
  return `<!DOCTYPE html><html><body><script>
var frame = document.createElement("iframe");
frame.style.width = "${process.env.IFRAME_W ?? "1496"}px"; frame.style.height = "1100px";
frame.onload = function() { (function() {
  var w = frame.contentWindow, d = frame.contentDocument, r = {};
  function time(fn) { var t = performance.now(); fn(); return Math.round(performance.now() - t); }
  var canvas = d.getElementById("rg-canvas"), search = d.getElementById("rg-search");
  var rect = canvas.getBoundingClientRect();
  r.rect = [rect.width, rect.height, canvas.width, canvas.height];
  r.nodes = JSON.parse(d.getElementById("rg-data").textContent).nodes.length;
  r.pointermoveMs = time(function() { canvas.dispatchEvent(new w.MouseEvent("pointermove", { clientX: rect.left + 600, clientY: rect.top + 400, bubbles: true })); });
  r.wheelMs = time(function() { canvas.dispatchEvent(new w.WheelEvent("wheel", { deltaY: -100, bubbles: true })); });
  r.searchNoMatchMs = time(function() { search.value = "zzzzzz"; search.dispatchEvent(new w.Event("input", { bubbles: true })); });
  r.searchOneMatchMs = time(function() { search.value = "symbol1"; search.dispatchEvent(new w.Event("input", { bubbles: true })); });
  r.searchAllMatchMs = time(function() { search.value = "symbol"; search.dispatchEvent(new w.Event("input", { bubbles: true })); });
  // click at the VISUAL position of each node (canvas px scaled to the CSS box) and count correct picks
  var data = JSON.parse(d.getElementById("rg-data").textContent), details = d.getElementById("rg-details");
  var xs = data.nodes.map(function(n) { return n.x; }), ys = data.nodes.map(function(n) { return n.y; });
  var view = w.fitView(xs, ys, canvas.width, canvas.height, 36);
  var ok = 0, none = 0, other = 0, sx = rect.width / canvas.width, sy = rect.height / canvas.height;
  for (var i = 0; i < Math.min(${process.env.CLICKS ?? "300"}, data.nodes.length); i++) {
    var s = w.worldToScreen(view, data.nodes[i].x, data.nodes[i].y);
    details.textContent = "";
    canvas.dispatchEvent(new w.MouseEvent("click", { clientX: rect.left + s.x * sx, clientY: rect.top + s.y * sy, bubbles: true }));
    var t = details.textContent;
    if (!t) none++; else if (t.indexOf(data.nodes[i].label + " (") === 0) ok++; else other++;
  }
  r.clickAtVisualPosition = { tried: Math.min(${process.env.CLICKS ?? "300"}, data.nodes.length), correct: ok, noSelection: none, wrongNode: other, scaleX: sx, scaleY: sy };
  var x = new XMLHttpRequest(); x.open("POST", "/report", false); x.send(JSON.stringify(r));
  document.body.setAttribute("data-done", "1");
})(); };
frame.src = "/${page}";
document.body.appendChild(frame);
</script></body></html>`;
}
const proc = Bun.spawn(
  ["google-chrome", "--headless=new", "--disable-gpu", "--no-first-run", "--disable-extensions", `--user-data-dir=${profile}`, "--dump-dom", `http://127.0.0.1:${server.port}/probe.html`],
  { cwd: SCRATCH, stdout: "pipe", stderr: "pipe", killSignal: "SIGKILL" },
);
const timer = setTimeout(() => proc.kill("SIGKILL"), 110000);
const [dom] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
await proc.exited;
clearTimeout(timer);
server.stop(true);
const out = { label, page, done: dom.includes('data-done="1"'), reports };
writeFileSync(join(SCRATCH, `h8-${label}.json`), JSON.stringify(out));
console.log(JSON.stringify(out));
