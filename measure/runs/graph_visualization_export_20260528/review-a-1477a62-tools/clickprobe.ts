// Review A Phase 3: click probe. Copies an exported page into scratch and appends one probe script.
// The probe finds where node i is drawn (canvas pixels mapped to CSS pixels), dispatches a click
// there, and records the details text in body data attributes. The exported file is not changed.
import { readFileSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1477a62";
const page = process.argv[2] ?? "oracle/s8.html";
const html = readFileSync(join(S, page), "utf8");
const probe = `<script>
(function () {
  var data = JSON.parse(document.getElementById("rg-data").textContent);
  var canvas = document.getElementById("rg-canvas");
  var details = document.getElementById("rg-details");
  var xs = data.nodes.map(function (n) { return n.x; }), ys = data.nodes.map(function (n) { return n.y; });
  var view = fitView(xs, ys, canvas.width, canvas.height, 36);
  var rect = canvas.getBoundingClientRect();
  var hits = 0, wrong = 0, misses = 0, tried = 0, sample = "";
  for (var i = 0; i < data.nodes.length; i++) {
    var p = worldToScreen(view, xs[i], ys[i]);
    var cx = rect.left + p.x * rect.width / canvas.width, cy = rect.top + p.y * rect.height / canvas.height;
    canvas.dispatchEvent(new MouseEvent("click", { clientX: cx, clientY: cy, bubbles: true }));
    tried++;
    var text = details.textContent;
    var want = data.nodes[i].label + " (" + data.nodes[i].type + ")";
    if (text.indexOf(want) === 0) hits++; else if (text === "") misses++; else wrong++;
    if (i === data.nodes.length - 1) sample = "want=" + want + " got=" + text.split("\\n")[0];
  }
  document.body.dataset.probe = "tried=" + tried + " hits=" + hits + " wrong=" + wrong + " misses=" + misses +
    " css=" + Math.round(rect.width) + "x" + Math.round(rect.height) + " canvas=" + canvas.width + "x" + canvas.height + " " + sample;
})();
</script>`;
// Control: with "control", the canvas shows at exactly its pixel size, so CSS and canvas pixels agree.
const control = process.argv[3] === "control";
const styled = control ? html.replace("</head>", "<style>canvas{width:1200px!important;height:800px!important;min-height:0!important}</style>\n</head>") : html;
const out = join(S, (control ? "control-" : "probe-") + page.replace(/\//g, "_"));
writeFileSync(out, styled.replace("</body>", probe + "\n</body>"));
console.log(out);
