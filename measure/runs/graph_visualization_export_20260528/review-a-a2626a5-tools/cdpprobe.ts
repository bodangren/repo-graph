// Review A r2: real-input probe of an exported page in headless Chrome over the DevTools protocol.
// Input.dispatchMouseEvent makes the browser itself produce pointer, click and wheel events.
// Expected positions come from this file's own fitView formula, not from the page code.
// Usage: bun cdpprobe.ts <width> <height> <page.html> [<page.html> ...]
import { existsSync, mkdirSync, readFileSync, rmSync } from "fs";
import { join } from "path";

const S = "/home/daniebo/.cache/repo-graph-scratch/review-a-a2626a5";
const [W, H, ...pages] = process.argv.slice(2);
const profile = join(S, `chrome-profile-${W}x${H}`);
rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
const chrome = Bun.spawn(["google-chrome", "--headless=new", "--no-sandbox", "--disable-gpu", "--no-first-run",
  "--remote-debugging-port=0", `--user-data-dir=${profile}`, `--window-size=${W},${H}`,
  "--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE localhost", "about:blank"], { stdout: "ignore", stderr: "ignore", cwd: S, env: { ...process.env, TMPDIR: join(S, "tmp") } });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let port = "";
for (let i = 0; i < 100 && !port; i++) {
  await sleep(100);
  const f = join(profile, "DevToolsActivePort");
  if (existsSync(f)) port = readFileSync(f, "utf8").split("\n")[0]!;
}
const targets = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()) as Array<{ type: string; webSocketDebuggerUrl: string }>;
const ws = new WebSocket(targets.find((t) => t.type === "page")!.webSocketDebuggerUrl);
await new Promise((r) => (ws.onopen = r));
let seq = 0;
const pending = new Map<number, (v: any) => void>();
const events: Array<{ method: string; params: any }> = [];
ws.onmessage = (m) => {
  const msg = JSON.parse(String(m.data));
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)!(msg); pending.delete(msg.id); } else if (msg.method) events.push(msg);
};
function send(method: string, params: object = {}): Promise<any> {
  const id = ++seq;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((r) => pending.set(id, r));
}
async function ev(expr: string): Promise<any> {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true });
  if (r.result?.exceptionDetails) return { threw: r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text };
  return r.result?.result?.value;
}
const mouse = (type: string, x: number, y: number, extra: object = {}) =>
  send("Input.dispatchMouseEvent", { type, x, y, button: "none", ...extra });
async function click(x: number, y: number) {
  await mouse("mouseMoved", x, y);
  await mouse("mousePressed", x, y, { button: "left", buttons: 1, clickCount: 1 });
  await mouse("mouseReleased", x, y, { button: "left", buttons: 0, clickCount: 1 });
}
const details = () => ev(`document.getElementById("rg-details").textContent`);
const rectNow = () => ev(`(function(){var r=document.getElementById("rg-canvas").getBoundingClientRect();return {left:r.left,top:r.top,width:r.width,height:r.height,vh:innerHeight,vw:innerWidth}})()`);

// Independent view math.
function fit(xs: number[], ys: number[]) {
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  let k = Math.min(maxX - minX ? 1128 / (maxX - minX) : Infinity, maxY - minY ? 728 / (maxY - minY) : Infinity);
  if (!Number.isFinite(k)) k = 1;
  k = Math.max(0.01, Math.min(10, k));
  return { x: 600 - ((minX + maxX) * k) / 2, y: 400 - ((minY + maxY) * k) / 2, k };
}
const COLORS: Record<string, string> = { file: "#2563eb", function: "#059669", class: "#d97706", interface: "#7c3aed", type_alias: "#dc2626", variable: "#0891b2", import: "#db2777", export: "#65a30d" };

await send("Page.enable");
await send("Network.enable");
await send("Runtime.enable");
const colourMaps: Record<string, Record<string, string>> = {};
for (const page of pages) {
  events.length = 0;
  await send("Page.navigate", { url: "file://" + page });
  for (let i = 0; i < 100 && !events.some((e) => e.method === "Page.loadEventFired"); i++) await sleep(50);
  await sleep(200);
  const name = page.split("/").pop()!;
  const urls = events.filter((e) => e.method === "Network.requestWillBeSent").map((e) => e.params.request.url as string);
  const foreign = urls.filter((u) => u !== "file://" + page);
  const info = await ev(`(function(){var d=JSON.parse(document.getElementById("rg-data").textContent);return {nodes:d.nodes,edges:d.edges,edgeTypes:d.edgeTypes,scripts:document.scripts.length,rendered:document.body.dataset.rendered,cw:document.getElementById("rg-canvas").width,ch:document.getElementById("rg-canvas").height}})()`);
  await ev(`window.scrollTo(0, document.getElementById("rg-canvas").getBoundingClientRect().top + scrollY - 4)`);
  let rect = await rectNow();
  const xs: number[] = info.nodes.map((n: any) => n.x), ys: number[] = info.nodes.map((n: any) => n.y);
  let view = fit(xs, ys);
  const toCss = (wx: number, wy: number) => ({ x: rect.left + ((wx * view.k + view.x) * rect.width) / info.cw, y: rect.top + ((wy * view.k + view.y) * rect.height) / info.ch });
  const inView = (p: { x: number; y: number }) => p.x >= rect.left + 1 && p.x <= rect.left + rect.width - 1 && p.y >= rect.top + 1 && p.y <= Math.min(rect.top + rect.height, rect.vh) - 1;
  const want = (i: number) => info.nodes[i].label + " (" + info.nodes[i].type + ")";
  // A node is "coincident" when another node is drawn within 1 canvas pixel; the hit test then may pick either.
  const coincident = (i: number) => xs.some((x, j) => j !== i && Math.hypot((x - xs[i]!) * view.k, (ys[j]! - ys[i]!) * view.k) < 3);

  // 1. Click each node.
  let hits = 0, wrong = 0, wrongCoincident = 0, misses = 0, outside = 0;
  for (let i = 0; i < xs.length; i++) {
    const p = toCss(xs[i]!, ys[i]!);
    if (!inView(p)) { outside++; continue; }
    await click(p.x, p.y);
    const text = String(await details());
    if (text.startsWith(want(i) + "\n")) hits++;
    else if (text === "" || text.startsWith("Edge: ")) misses++;
    else if (coincident(i)) wrongCoincident++;
    else {
      wrong++;
      const near = Math.min(...xs.map((x, j) => (j === i ? Infinity : Math.hypot((x - xs[i]!) * view.k, (ys[j]! - ys[i]!) * view.k))));
      if (process.env.DEBUG) console.log(`    click ${i} want=${JSON.stringify(want(i))} got=${JSON.stringify(text.split("\n")[0])} nearestOther=${near.toFixed(2)}px`);
    }
  }
  // 2. Hover each edge midpoint (at most 600 edges).
  let ehits = 0, ewrong = 0, etried = 0;
  for (let j = 0; j < info.edges.length && etried < 600; j++) {
    const [a, b, t] = info.edges[j];
    if (a === b) continue;
    const p = toCss((xs[a]! + xs[b]!) / 2, (ys[a]! + ys[b]!) / 2);
    if (!inView(p)) continue;
    etried++;
    await mouse("mouseMoved", p.x, p.y);
    if ((await details()) === "Edge: " + info.edgeTypes[t]) ehits++; else ewrong++;
  }
  // 3. Wheel zoom in at node a; the node under the cursor must stay, other nodes move by the factor.
  let wheelLine = "wheel n/a";
  if (xs.length >= 2) {
    const a = Math.floor(xs.length / 3);
    const pa = toCss(xs[a]!, ys[a]!);
    const scrollBefore = await ev("scrollY");
    await mouse("mouseMoved", pa.x, pa.y);
    await mouse("mouseWheel", pa.x, pa.y, { deltaX: 0, deltaY: -100 });
    await sleep(150);
    const scrollAfter = await ev("scrollY");
    rect = await rectNow();
    const sx = ((pa.x - rect.left) * info.cw) / rect.width, sy = ((pa.y - rect.top) * info.ch) / rect.height;
    const k2 = Math.max(0.1, Math.min(8, view.k * 1.15));
    const wx = (sx - view.x) / view.k, wy = (sy - view.y) / view.k;
    view = { x: sx - wx * k2, y: sy - wy * k2, k: k2 };
    let wh = 0, wt = 0;
    const order = [a, ...Array.from({ length: xs.length }, (_, i) => i).filter((i) => i !== a)];
    for (const i of order) {
      if (wt >= 40) break;
      const p = toCss(xs[i]!, ys[i]!);
      if (!inView(p) || coincident(i)) continue;
      wt++;
      await click(p.x, p.y);
      if (String(await details()).startsWith(want(i) + "\n")) wh++;
    }
    wheelLine = `wheel k ${(k2 / 1.15 === view.k ? "" : "")}${fit(xs, ys).k.toFixed(3)}->${k2.toFixed(3)} clicks after zoom ${wh}/${wt} (first is the node under the cursor) scroll ${scrollBefore}->${scrollAfter}`;
  }
  // 4. Drag 100 CSS px right from the canvas centre; nodes must move 100 CSS px; the release click must not change the selection.
  let dragLine = "drag n/a";
  if (xs.length >= 1) {
    const sel = Math.floor(xs.length / 2);
    const ps = toCss(xs[sel]!, ys[sel]!);
    if (inView(ps)) await click(ps.x, ps.y);
    const before = String(await details());
    // Start the drag on an empty spot: search a point with no node or edge in a 12 CSS px box.
    let start = { x: rect.left + 8, y: rect.top + 8 };
    const cx = rect.left + rect.width / 2, cy = rect.top + Math.min(rect.height, rect.vh - rect.top) / 2;
    start = { x: cx, y: cy };
    await mouse("mouseMoved", start.x, start.y);
    await mouse("mousePressed", start.x, start.y, { button: "left", buttons: 1, clickCount: 1 });
    for (let s = 1; s <= 10; s++) await mouse("mouseMoved", start.x + s * 10, start.y, { button: "left", buttons: 1 });
    await mouse("mouseReleased", start.x + 100, start.y, { button: "left", buttons: 0, clickCount: 1 });
    // Move to a spot far from edges if possible; then details show the kept selection.
    const afterRelease = String(await details());
    view = { x: view.x + (100 * info.cw) / rect.width, y: view.y, k: view.k };
    let dh = 0, dt = 0;
    for (let i = 0; i < xs.length && dt < 40; i++) {
      const p = toCss(xs[i]!, ys[i]!);
      if (!inView(p) || coincident(i)) continue;
      dt++;
      await click(p.x, p.y);
      if (String(await details()).startsWith(want(i) + "\n")) dh++;
    }
    const keep = before.startsWith(want(sel) + "\n") ? (afterRelease === before || afterRelease.startsWith("Edge: ") ? "selection kept" : `selection changed to ${JSON.stringify(afterRelease.split("\n")[0])}`) : "no selection before";
    dragLine = `drag +100px clicks after pan ${dh}/${dt}; release click: ${keep}`;
  }
  // 5. Colours: legend swatches and the canvas pixel at each node centre (topmost node only).
  const legend = await ev(`Array.from(document.getElementById("rg-legend").children).reduce(function(a,c,i,all){if(c.style.backgroundColor){a.push([all[i+1].textContent.replace(/ \\(\\d+\\) $/,""),c.style.backgroundColor])}return a},[])`);
  const hex = (rgb: string) => "#" + rgb.match(/\d+/g)!.slice(0, 3).map((v) => Number(v).toString(16).padStart(2, "0")).join("");
  const lmap: Record<string, string> = {};
  for (const [t, c] of legend as Array<[string, string]>) lmap[t] = hex(c);
  colourMaps[name] = lmap;
  const knownOk = Object.entries(lmap).every(([t, c]) => !(t in COLORS) || COLORS[t] === c);
  // Reset view by reload, then sample pixels.
  await send("Page.reload");
  await sleep(500);
  view = fit(xs, ys);
  const pix = await ev(`(function(){var c=document.getElementById("rg-canvas"),g=c.getContext("2d"),d=JSON.parse(document.getElementById("rg-data").textContent),k=${view.k},vx=${view.x},vy=${view.y},out=[];for(var i=0;i<d.nodes.length;i++){var px=Math.round(d.nodes[i].x*k+vx),py=Math.round(d.nodes[i].y*k+vy);if(px<0||py<0||px>=c.width||py>=c.height){out.push(null);continue}var p=g.getImageData(px,py,1,1).data;out.push("#"+[p[0],p[1],p[2]].map(function(v){return v.toString(16).padStart(2,"0")}).join(""))}return out})()`);
  let pxOk = 0, pxBad = 0, pxSkip = 0;
  for (let i = 0; i < xs.length; i++) {
    const covered = xs.some((x, j) => j > i && Math.hypot((x - xs[i]!) * view.k, (ys[j]! - ys[i]!) * view.k) < 5 * view.k + 1);
    // Canvas readback can differ by 1 or 2 in a channel; allow 3.
    const close = (a: string, b: string | undefined) => !!b && [1, 3, 5].every((o) => Math.abs(parseInt(a.slice(o, o + 2), 16) - parseInt(b.slice(o, o + 2), 16)) <= 3);
    if (covered || pix[i] === null) { pxSkip++; continue; }
    if (close(pix[i], lmap[info.nodes[i].type])) pxOk++;
    else {
      pxBad++;
      const near = Math.min(...xs.map((x, j) => (j === i ? Infinity : Math.hypot((x - xs[i]!) * view.k, (ys[j]! - ys[i]!) * view.k))));
      if (process.env.DEBUG) console.log(`    pixel ${i} type=${info.nodes[i].type} want=${lmap[info.nodes[i].type]} got=${pix[i]} nearestOther=${near.toFixed(2)}px`);
    }
  }
  console.log(`${W}x${H} ${name}: nodes=${xs.length} edges=${info.edges.length} scripts=${info.scripts} rendered=${info.rendered} foreignRequests=${foreign.length} css=${Math.round(rect.width)}x${Math.round(rect.height)} fitK=${fit(xs, ys).k.toExponential(2)}`);
  console.log(`  click: tried=${xs.length - outside} hits=${hits} wrong=${wrong} wrongCoincident=${wrongCoincident} misses=${misses} outsideViewport=${outside}`);
  console.log(`  hover: tried=${etried} typeShown=${ehits} other=${ewrong}`);
  console.log(`  ${wheelLine}`);
  console.log(`  ${dragLine}`);
  console.log(`  colours: legend=${JSON.stringify(lmap)} knownTypesMatchTable=${knownOk} nodePixels ok=${pxOk} bad=${pxBad} skipped=${pxSkip}`);
}
// Same type, same colour across pages.
const merged: Record<string, Set<string>> = {};
for (const m of Object.values(colourMaps)) for (const [t, c] of Object.entries(m)) (merged[t] ??= new Set()).add(c);
console.log(`colour per type across ${Object.keys(colourMaps).length} pages: ${Object.entries(merged).map(([t, s]) => `${t}=${[...s].join("|")}`).join(" ")} consistent=${Object.values(merged).every((s) => s.size === 1)}`);
// fitView at scale in Chrome.
const fv = await ev(`(function(){var out=[];[200000,1000000].forEach(function(n){var a=Array.from({length:n},function(_,i){return i*0.5});try{var v=fitView(a,a,1200,800,36);out.push(n+":"+[v.x,v.y,v.k].every(Number.isFinite))}catch(e){out.push(n+":threw "+e.message)}});try{Math.min.apply(null,Array.from({length:200000},function(_,i){return i}));out.push("apply200000:ok")}catch(e){out.push("apply200000:threw "+e.message)}return out.join(" ")})()`);
console.log(`fitView in Chrome: ${JSON.stringify(fv)}`);
ws.close();
chrome.kill();
await chrome.exited;
