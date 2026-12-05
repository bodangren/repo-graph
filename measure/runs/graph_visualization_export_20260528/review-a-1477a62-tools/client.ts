// Review A Phase 3: client logic boundary rows, layout cost and determinism, hostile page build.
// Imports the HEAD scratch copy. Writes only under the scratch folder.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-1477a62";
const C = join(S, "copy/graphing-tools");
const { CLIENT_LOGIC } = await import(join(C, "export-html-client.ts"));
const { computeLayout } = await import(join(C, "export-layout.ts"));
const { makeHostileDb } = await import(join(C, "export-cli-common.test.ts"));

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => { if (!ok) failures++; console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " :: " + detail : ""}`); };
const api = new Function(`${CLIENT_LOGIC}; return { matchNodesByLabel, hitTestNode, hitTestEdge, screenToWorld, worldToScreen, zoomAt, fitView, nodeDetails, legendTypes };`)();

// pick by radius
check("hit at exactly radius (diagonal 3-4-5)", api.hitTestNode([0], [0], 3, 4, 5) === 0);
check("miss just outside radius", api.hitTestNode([0], [0], 3, 4.0001, 5) === -1);
check("tie gives lowest index", api.hitTestNode([-1, 1, 1], [0, 0, 0], 0, 0, 1) === 0);
check("nearest wins over lower index", api.hitTestNode([0, 3], [0, 0], 2.5, 0, 5) === 1);
check("duplicate coordinates give lowest index", api.hitTestNode([2, 2], [2, 2], 2, 2, 0) === 0);
check("radius 0 exact point", api.hitTestNode([7], [7], 7, 7, 0) === 0);
check("no nodes gives -1", api.hitTestNode([], [], 0, 0, 10) === -1);
// edges
check("edge projection beyond the end uses the endpoint", api.hitTestEdge([0, 10], [0, 0], [[0, 1]], 12, 0, 2) === 0 && api.hitTestEdge([0, 10], [0, 0], [[0, 1]], 12.01, 0, 2) === -1);
check("nearest edge of two", api.hitTestEdge([0, 10, 0, 10], [0, 0, 5, 5], [[0, 1], [2, 3]], 5, 3, 5) === 1);
check("edge tie gives the lowest index", api.hitTestEdge([0, 10, 0, 10], [0, 0, 4, 4], [[0, 1], [2, 3]], 5, 2, 5) === 0);
// search
check("search case-insensitive, ascending", JSON.stringify(api.matchNodesByLabel(["xAb", "ab", "AB", "c"], "Ab")) === "[0,1,2]");
check("search regex chars literal", JSON.stringify(api.matchNodesByLabel(["a+b", "aab", "(x)", "x"], "a+b")) === "[0]" && JSON.stringify(api.matchNodesByLabel(["(x)", "x"], "(x)")) === "[0]");
check("search trims the query", JSON.stringify(api.matchNodesByLabel(["foo bar"], "  bar ")) === "[0]");
check("search blank and empty", api.matchNodesByLabel(["a"], "").length === 0 && api.matchNodesByLabel(["a"], "\t \n").length === 0);
// zoom
const v = { x: 3, y: 7, k: 1.5 };
for (const [sx, sy, f] of [[0, 0, 1.15], [400, 300, 0.87], [-50, 999, 3]] as const) {
  const z = api.zoomAt(v, sx, sy, f, 0.1, 8);
  const a = api.screenToWorld(v, sx, sy), b = api.screenToWorld(z, sx, sy);
  check(`zoom keeps (${sx},${sy}) fixed f=${f}`, Math.abs(a.x - b.x) < 1e-9 && Math.abs(a.y - b.y) < 1e-9 && Math.abs(z.k - v.k * f) < 1e-12);
}
const low = api.zoomAt({ x: 1, y: 2, k: 0.2 }, 10, 10, 0.1, 0.1, 8);
check("zoom clamps at kMin and keeps the cursor point", low.k === 0.1 && Math.abs(api.screenToWorld(low, 10, 10).x - api.screenToWorld({ x: 1, y: 2, k: 0.2 }, 10, 10).x) < 1e-9);
check("zoom at kMin out leaves the view unchanged", JSON.stringify(api.zoomAt({ x: 1, y: 2, k: 0.1 }, 10, 10, 0.5, 0.1, 8)) === JSON.stringify({ x: 1, y: 2, k: 0.1 }));
// fit
function inside(xs: number[], ys: number[], w: number, h: number, p: number) {
  const view = api.fitView(xs, ys, w, h, p);
  return xs.every((x, i) => { const s = api.worldToScreen(view, x, ys[i]!); return s.x >= p - 1e-9 && s.x <= w - p + 1e-9 && s.y >= p - 1e-9 && s.y <= h - p + 1e-9; });
}
check("fit many points inside padding box", inside([-500, 1200, 3, 40], [9, -300, 700, 2], 1200, 800, 36));
check("fit a horizontal line", inside([0, 100, 50], [5, 5, 5], 1200, 800, 36));
check("fit a vertical line", inside([5, 5], [0, 1000], 1200, 800, 36));
check("fit one point to the center", (() => { const f = api.fitView([7], [9], 1200, 800, 36); const s = api.worldToScreen(f, 7, 9); return s.x === 600 && s.y === 400; })());
check("fit empty is finite", (() => { const f = api.fitView([], [], 1200, 800, 36); return [f.x, f.y, f.k].every(Number.isFinite); })());
// fit on the real layout at 10 000 nodes stays inside (k clamp 0.01 to 10)
// details and legend
const nodes = [{ id: "a", label: "A", type: "t2", file: "f", package: null }, { id: "b", label: "B", type: "t1", file: "", package: "p" }, { id: "c", label: "C", type: "t2", file: "", package: "p" }];
const edges = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [2, 0, 0]];
const d0 = api.nodeDetails(nodes, edges, 0);
check("details self loop counts in and out", d0.outgoing === 2 && d0.incoming === 3 && d0.package === null && d0.id === "a");
const d2 = api.nodeDetails(nodes, edges, 2);
check("details out only", d2.outgoing === 1 && d2.incoming === 0);
check("legend counts sorted", JSON.stringify(api.legendTypes(nodes)) === JSON.stringify([{ type: "t1", count: 1 }, { type: "t2", count: 2 }]));
check("legend prototype type names", JSON.stringify(api.legendTypes([{ type: "__proto__" }, { type: "constructor" }, { type: "__proto__" }])) === JSON.stringify([{ type: "__proto__", count: 2 }, { type: "constructor", count: 1 }]));
// global leak: CLIENT_LOGIC declares only functions
const names = [...CLIENT_LOGIC.matchAll(/^(?:function\s+(\w+)|var\s+(\w+)|let\s+(\w+)|const\s+(\w+))/gm)].map((m: RegExpMatchArray) => m.slice(1).find(Boolean));
check("CLIENT_LOGIC top level holds 9 function declarations only", JSON.stringify(names) === JSON.stringify(["matchNodesByLabel", "hitTestNode", "hitTestEdge", "screenToWorld", "worldToScreen", "zoomAt", "fitView", "nodeDetails", "legendTypes"]), JSON.stringify(names));

// layout: own counter in an instrumented copy of export-layout.ts
const src = readFileSync(join(C, "export-layout.ts"), "utf8");
const instr = src
  .replace("const force = 22 / distanceSquared;", "const force = 22 / distanceSquared; (globalThis as any).__rep++;")
  .replace("const distance = Math.hypot(dx, dy) || 0.001;", "const distance = Math.hypot(dx, dy) || 0.001; (globalThis as any).__spr++;");
const ok = instr !== src && instr.includes("__rep++") && instr.includes("__spr++");
mkdirSync(join(S, "instr"), { recursive: true });
writeFileSync(join(S, "instr/export-layout.ts"), instr);
const { computeLayout: instrumented } = await import(join(S, "instr/export-layout.ts"));
function edgesFor(n: number, m: number): Array<[number, number]> {
  const e: Array<[number, number]> = [];
  for (let j = 0; j < m; j++) { const s = j % n; let t = (j * 31 + 17) % n; if (t === s) t = (t + 1) % n; e.push([s, t]); }
  return e;
}
for (const [n, m] of [[10000, 13000], [2604, 3767], [50000, 65000], [1, 0], [2, 1]] as const) {
  (globalThis as any).__rep = 0; (globalThis as any).__spr = 0;
  const e = edgesFor(n, m);
  const t0 = performance.now();
  const r = instrumented(n, e);
  const ms = Math.round(performance.now() - t0);
  const own = (globalThis as any).__rep + (globalThis as any).__spr;
  const again = computeLayout(n, e);
  const same = JSON.stringify(again.x) === JSON.stringify(r.x) && JSON.stringify(again.y) === JSON.stringify(r.y) && again.interactions === r.interactions;
  const finite = r.x.every(Number.isFinite) && r.y.every(Number.isFinite);
  const oneDec = [...r.x, ...r.y].every((x: number) => /^-?\d+(\.\d)?$/.test(String(x)));
  const iters = Math.max(2, Math.min(24, Math.floor(24000 / n)));
  check(`layout n=${n} m=${m}`, ok && own === r.interactions && same && finite && oneDec && (n !== 10000 || r.interactions <= 50000000),
    `reported=${r.interactions} own=${own} repulsion=${(globalThis as any).__rep} springs=${(globalThis as any).__spr} iterations=${iters} ${ms}ms deterministic=${same} finite=${finite} oneDecimal=${oneDec}`);
}
// coincident points: all nodes on one spot (no NaN) is impossible by the spiral seed; check distinct seeds
const small = computeLayout(5, []);
check("layout seeds distinct points", new Set(small.x.map((x: number, i: number) => `${x},${small.y[i]}`)).size === 5);
// invalid edges are ignored
const bad = computeLayout(3, [[0, 5], [-1, 0], [0.5, 1], [0, 1]] as any);
check("layout ignores out-of-range edges", bad.x.length === 3 && bad.x.every(Number.isFinite));

// hostile database for the Chrome run
rmSync(join(S, "hostile"), { recursive: true, force: true });
mkdirSync(join(S, "hostile"), { recursive: true });
console.log(`hostile db: ${makeHostileDb(join(S, "hostile"))}`);
console.log(`client checks failures ${failures}`);
