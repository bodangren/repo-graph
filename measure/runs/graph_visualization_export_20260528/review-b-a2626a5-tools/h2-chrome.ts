// h2: load exported pages in headless Chrome through a loopback server; probe page drives the page under test.
// usage: bun h2-chrome.ts <dir with page-*.html> <label> [extra chrome flags...]
import { readFileSync, writeFileSync, mkdirSync } from "fs";
import { join } from "path";
import { SCRATCH } from "./lib";

const dir = process.argv[2]!;
const label = process.argv[3] ?? "run";
const pages = (process.argv[4] ?? "page-none.html").split(",");
const interact = process.argv[5] !== "static";
const budget = Number(process.argv[6] ?? 20000);
const profile = join(SCRATCH, "chrome-profile-" + label);
mkdirSync(profile, { recursive: true });

const requests: string[] = [];
const reports: Record<string, unknown>[] = [];
const server = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  async fetch(req) {
    const url = new URL(req.url);
    requests.push(`${req.method} ${url.pathname}${url.search}`);
    if (url.pathname === "/probe.html") return new Response(probeHtml(), { headers: { "content-type": "text/html" } });
    if (url.pathname === "/report" && req.method === "POST") {
      reports.push((await req.json()) as Record<string, unknown>);
      return new Response("ok");
    }
    if (/^\/[\w.-]+\.html$/.test(url.pathname) && url.pathname !== "/probe.html") {
      return new Response(readFileSync(join(dir, url.pathname.slice(1))), { headers: { "content-type": "text/html" } });
    }
    return new Response("not found", { status: 404 });
  },
});

function probeHtml(): string {
  return `<!DOCTYPE html><html><body><script>
var pages = ${JSON.stringify(pages)}, interact = ${interact};
var results = [];
function fin() {
  var xhr = new XMLHttpRequest();
  xhr.open("POST", "/report", false);
  xhr.send(JSON.stringify({ results: results }));
  document.body.setAttribute("data-done", "1");
}
function runPage(i) {
  if (i >= pages.length) { fin(); return; }
  var frame = document.createElement("iframe");
  frame.style.width = "1496px"; frame.style.height = "1100px";
  var started = performance.now();
  frame.onload = function() {
    var loadMs = Math.round(performance.now() - started);
    setTimeout(function() {
      var w = frame.contentWindow, d = frame.contentDocument;
      var r = { page: pages[i], loadMs: loadMs };
      try {
        r.pwned = ["__pwned", "__pwned2", "__pwned3"].map(function(k) { return k + "=" + String(w[k]); });
        var tags = {}; var all = d.querySelectorAll("*");
        for (var a = 0; a < all.length; a++) tags[all[a].tagName] = (tags[all[a].tagName] || 0) + 1;
        r.elementCount = all.length; r.tags = tags;
        r.onAttrs = []; for (var b = 0; b < all.length; b++) for (var c = 0; c < all[b].attributes.length; c++) { var nm = all[b].attributes[c].name; if (/^on/i.test(nm) || nm === "href" || nm === "src") r.onAttrs.push(all[b].tagName + "." + nm); }
        r.rendered = d.body.dataset.rendered; r.title = d.title; r.h1 = d.querySelector("h1").textContent;
        r.legendLen = d.getElementById("rg-legend").textContent.length;
        r.legendChildren = d.getElementById("rg-legend").children.length;
        // delta checks: swatch style attributes, legend markup, any attribute besides id/class/style/standard ones
        var lg = d.getElementById("rg-legend");
        r.legendTags = {}; var lgAll = lg.querySelectorAll("*");
        for (var z = 0; z < lgAll.length; z++) r.legendTags[lgAll[z].tagName] = (r.legendTags[lgAll[z].tagName] || 0) + 1;
        r.swatchStyleAttrs = []; r.legendAttrNames = {};
        for (var z2 = 0; z2 < lgAll.length; z2++) {
          for (var z3 = 0; z3 < lgAll[z2].attributes.length; z3++) r.legendAttrNames[lgAll[z2].attributes[z3].name] = (r.legendAttrNames[lgAll[z2].attributes[z3].name] || 0) + 1;
          var sa = lgAll[z2].getAttribute("style"); if (sa !== null) r.swatchStyleAttrs.push(sa);
        }
        var palette = ["#2563eb", "#059669", "#d97706", "#7c3aed", "#dc2626", "#0891b2", "#db2777", "#65a30d"].map(function(c) { var t = d.createElement("span"); t.style.backgroundColor = c; return t.style.backgroundColor; });
        var stylePattern = /^display: inline-block; width: 0\\.7em; height: 0\\.7em; background-color: (rgb\\(\\d+, \\d+, \\d+\\)); margin-right: 0\\.25em;$/;
        r.swatchStyleOk = 0; r.swatchStyleBad = []; r.swatchColorsInPalette = 0; r.swatchColorsOutside = 0;
        for (var z4 = 0; z4 < r.swatchStyleAttrs.length; z4++) {
          var mm = stylePattern.exec(r.swatchStyleAttrs[z4]);
          if (mm) { r.swatchStyleOk++; if (palette.indexOf(mm[1]) >= 0) r.swatchColorsInPalette++; else r.swatchColorsOutside++; } else r.swatchStyleBad.push(r.swatchStyleAttrs[z4].slice(0, 120));
        }
        r.legendInnerHTMLHasLt = (lg.innerHTML.replace(/<\\/?span[^>]*>/g, "").indexOf("<") !== -1);
        r.allAttrNames = {};
        for (var z5 = 0; z5 < all.length; z5++) for (var z6 = 0; z6 < all[z5].attributes.length; z6++) { var an = all[z5].tagName + "." + all[z5].attributes[z6].name; r.allAttrNames[an] = (r.allAttrNames[an] || 0) + 1; }
        var cv = d.getElementById("rg-canvas"), ctx2 = cv.getContext("2d"), px = ctx2.getImageData(0, 0, cv.width, cv.height).data, painted = 0;
        for (var z7 = 3; z7 < px.length; z7 += 4) if (px[z7] !== 0) painted++;
        r.canvasPaintedPixels = painted;
        r.csp = !!d.querySelector('meta[http-equiv]');
        r.cspHeaderless = true;
        if (interact) {
          var data = JSON.parse(d.getElementById("rg-data").textContent);
          var canvas = d.getElementById("rg-canvas"), details = d.getElementById("rg-details"), search = d.getElementById("rg-search");
          var xs = data.nodes.map(function(n) { return n.x; }), ys = data.nodes.map(function(n) { return n.y; });
          var view = w.fitView(xs, ys, canvas.width, canvas.height, 36);
          var rect = canvas.getBoundingClientRect();
          var hits = 0, bad = 0, maxChildren = 0, lastText = "";
          for (var n = 0; n < data.nodes.length; n++) {
            var s = w.worldToScreen(view, data.nodes[n].x, data.nodes[n].y);
            canvas.dispatchEvent(new w.MouseEvent("click", { clientX: rect.left + s.x, clientY: rect.top + s.y, bubbles: true }));
            var t = details.textContent;
            if (t) { hits++; lastText = t; }
            maxChildren = Math.max(maxChildren, details.children.length);
            if (details.innerHTML.indexOf("<") !== -1) bad++;
          }
          r.clickHits = hits; r.clickBadInnerHTML = bad; r.detailsMaxChildren = maxChildren;
          // hover on edge midpoints
          var eh = 0, eBad = 0;
          for (var e = 0; e < data.edges.length; e++) {
            var A = data.nodes[data.edges[e][0]], B = data.nodes[data.edges[e][1]];
            var m = w.worldToScreen(view, (A.x + B.x) / 2, (A.y + B.y) / 2);
            canvas.dispatchEvent(new w.MouseEvent("pointermove", { clientX: rect.left + m.x, clientY: rect.top + m.y, bubbles: true }));
            if (details.textContent.indexOf("Edge: ") === 0) eh++;
            if (details.children.length || details.innerHTML.indexOf("<") !== -1) eBad++;
          }
          r.edgeHoverHits = eh; r.edgeHoverBad = eBad; r.edgeTypeSample = data.edgeTypes.length;
          // search with every label and some hostile strings
          var sBad = 0, sMatches = 0;
          var qs = data.nodes.map(function(n) { return n.label; }).concat(["<script>", "<\\/script>", "<img", "\\\\", "a"]);
          for (var q = 0; q < qs.length; q++) {
            search.value = qs[q];
            search.dispatchEvent(new w.Event("input", { bubbles: true }));
            sMatches++;
          }
          r.searches = sMatches;
          r.pwnedAfter = ["__pwned", "__pwned2", "__pwned3"].map(function(k) { return k + "=" + String(w[k]); });
          var all2 = d.querySelectorAll("*"); r.elementCountAfter = all2.length;
        }
      } catch (err) { r.error = String(err && err.stack || err); }
      results.push(r);
      frame.remove();
      runPage(i + 1);
    }, 300);
  };
  frame.src = "/" + pages[i];
  document.body.appendChild(frame);
}
runPage(0);
</script></body></html>`;
}

const extra = process.argv.slice(7);
const args = [
  "google-chrome",
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-networking",
  `--user-data-dir=${profile}`,
  "--enable-logging=stderr",
  "--v=0",
  `--virtual-time-budget=${budget}`,
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1",
  ...extra,
  "--dump-dom",
  `http://127.0.0.1:${server.port}/probe.html`,
];
const t0 = performance.now();
const proc = Bun.spawn(args, { cwd: SCRATCH, stdout: "pipe", stderr: "pipe", killSignal: "SIGKILL" });
const timer = setTimeout(() => proc.kill("SIGKILL"), 110000);
const [dom, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
await proc.exited;
clearTimeout(timer);
const ms = Math.round(performance.now() - t0);
server.stop(true);
const consoleLines = err.split("\n").filter((l) => /CONSOLE|PWNED|pwned/i.test(l));
const out = {
  label,
  ms,
  exit: proc.exitCode,
  domLen: dom.length,
  domDone: dom.includes('data-done="1"'),
  requests,
  consoleLines: consoleLines.slice(0, 20),
  pwnedInStderr: /PWNED/.test(err),
  reports,
};
writeFileSync(join(SCRATCH, `h2-${label}.json`), JSON.stringify(out, null, 1));
console.log(JSON.stringify(out, null, 1));
