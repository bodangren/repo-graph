// Review C r2 (a2626a5): drive one exported page in headless Chrome over CDP and check the page contract.
// The export file is never modified. A recorder script (cdp.ts RECORDER) logs the canvas calls of the last frame.
// Usage: bun page-r2.ts <scratch-root> <html-file> <viewportW> <viewportH> [db|-] [maxClicks]
import { launch, killChrome, Page, RECORDER } from "../review-c-1477a62-tools/cdp";
import { Database } from "bun:sqlite";

const S = process.argv[2]!;
const file = process.argv[3]!;
const VW = Number(process.argv[4] ?? 1280);
const VH = Number(process.argv[5] ?? 800);
const dbPath = process.argv[6] && process.argv[6] !== "-" ? process.argv[6] : undefined;
const maxClicks = Number(process.argv[7] ?? 400);
const port = 9300 + Math.floor(Math.random() * 400);
const name = file.split("/").pop()!;
let fails = 0;
const rec = (label: string, ok: boolean | null, detail: string) => {
  if (ok === false) fails++;
  console.log(`${ok === null ? "INFO" : ok ? "ok  " : "FAIL"} ${label}: ${detail}`);
};

const chrome = await launch(S, port, VW, VH);
try {
  const page = await Page.open(chrome);
  await page.viewport(VW, VH);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  const ms = await page.navigate("file://" + file);
  const data = await page.eval<any>("JSON.parse(document.getElementById('rg-data').textContent)");
  const n = data.nodes.length;
  rec("R1 render", (await page.eval<string>("document.body.dataset.rendered ?? 'unset'")) === String(n), `nodes=${n} load=${ms.toFixed(0)}ms console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);

  const geom = () => page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();var cs=getComputedStyle(c);return {left:r.left,top:r.top,w:r.width,h:r.height,iw:c.width,ih:c.height,bl:parseFloat(cs.borderLeftWidth),bt:parseFloat(cs.borderTopWidth),cw:c.clientWidth,ch:c.clientHeight,vw:innerWidth,vh:innerHeight}})()`);
  const summary = (limit?: number) => page.eval<any>(`window.__summary(${limit ?? 100000})`);
  const details = () => page.eval<string>("document.getElementById('rg-details').textContent");
  const clearDetails = () => page.eval("document.getElementById('rg-details').textContent=''");
  let g = await geom();
  const vpos = (gg: any, ix: number, iy: number) => ({ x: gg.left + gg.bl + (ix * gg.cw) / gg.iw, y: gg.top + gg.bt + (iy * gg.ch) / gg.ih });
  const bpos = (s: any, i: number) => ({ x: s.fills[i].x * s.t.k + s.t.x, y: s.fills[i].y * s.t.k + s.t.y });
  let s0 = await summary();
  const pts = Array.from({ length: n }, (_, i) => bpos(s0, i));
  const inCanvas = (p: { x: number; y: number }) => p.x >= 0 && p.x <= g.iw && p.y >= 0 && p.y <= g.ih;
  const outside = pts.filter((p) => !inCanvas(p)).length;
  const finite = pts.filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y)).length;
  rec("R2 geometry", null, `viewport=${g.vw}x${g.vh} canvas css=${g.w.toFixed(0)}x${g.h.toFixed(0)} bitmap=${g.iw}x${g.ih} fit k=${s0.t.k.toFixed(3)} drawn node radius=${(5 * s0.t.k).toFixed(1)} bitmap px`);
  rec("R2 fit: nodes inside the canvas after the first fit", n === 0 || outside === 0, `inside=${n - outside} outside=${outside} of ${n} (finite positions ${finite})`);
  await page.screenshot(`${S}/out/r2-${name}-${VW}x${VH}.png`);

  // expected details text
  const dbCounts = new Map<string, { out: number; inn: number }>();
  if (dbPath) {
    const db = new Database(dbPath, { readonly: true });
    const ids = new Set<string>(data.nodes.map((x: any) => x.id));
    for (const id of ids) dbCounts.set(id, { out: 0, inn: 0 });
    for (const r of db.query("SELECT DISTINCT source, target, type FROM edges").all() as any[]) {
      if (ids.has(r.source) && ids.has(r.target)) {
        dbCounts.get(r.source)!.out++;
        dbCounts.get(r.target)!.inn++;
      }
    }
    db.close();
  }
  const expectText = (i: number) => {
    const nd = data.nodes[i];
    let out = 0, inn = 0;
    if (dbPath) { const c = dbCounts.get(nd.id)!; out = c.out; inn = c.inn; }
    else for (const e of data.edges) { if (e[0] === i) out++; if (e[1] === i) inn++; }
    return `${nd.label} (${nd.type})\n${nd.file}\npackage_id: ${nd.package}\nIncoming: ${inn} · Outgoing: ${out}`;
  };

  // R3 click at the centre of each drawn node (all nodes, or an even sample when n > maxClicks)
  const idx = n <= maxClicks ? Array.from({ length: n }, (_, i) => i) : Array.from({ length: maxClicks }, (_, k) => Math.floor((k * n) / maxClicks));
  let hit = 0, tried = 0, off = 0, detailsExact = 0;
  const misses: string[] = [];
  const reasons: Record<string, number> = {};
  for (const i of idx) {
    const p = pts[i]!;
    if (!inCanvas(p)) { off++; reasons["node outside the canvas after fit"] = (reasons["node outside the canvas after fit"] ?? 0) + 1; continue; }
    tried++;
    const v = vpos(g, p.x, p.y);
    await page.click(v.x, v.y);
    const t = await details();
    if (t.startsWith(data.nodes[i].label + " (")) { hit++; if (t === expectText(i)) detailsExact++; }
    else {
      let near = Infinity;
      for (let j = 0; j < n; j++) if (j !== i) near = Math.min(near, Math.hypot(pts[j]!.x - p.x, pts[j]!.y - p.y));
      const why = near < 2.5 ? "another node within 2.5 bitmap px (overlap)" : "other";
      reasons[why] = (reasons[why] ?? 0) + 1;
      if (misses.length < 5) misses.push(`${JSON.stringify(data.nodes[i].label)} nn=${near.toFixed(1)}px got=${JSON.stringify(t.slice(0, 40))}`);
    }
    await clearDetails();
  }
  const pct = tried ? (100 * hit) / tried : 0;
  rec("R3 click at the centre of each drawn node", n === 0 ? null : off === 0 && pct >= 95, `${hit} of ${tried} clicked nodes selected (${pct.toFixed(1)}%); sampled ${idx.length} of ${n}; not clickable (outside canvas)=${off}; miss reasons=${JSON.stringify(reasons)} ${misses.join(" | ")}`);
  rec("R3 details text equals label (type) / file / package_id / Incoming / Outgoing from the " + (dbPath ? "DB" : "data block"), tried === 0 ? null : detailsExact === hit, `${detailsExact} of ${hit} selected nodes show the exact text`);
  if (hit > 0) {
    const first = idx.find((i) => inCanvas(pts[i]!))!;
    const v = vpos(g, pts[first]!.x, pts[first]!.y);
    await page.click(v.x, v.y);
    rec("R3 sample details", null, JSON.stringify(await details()));
    await clearDetails();
  }

  // R3b click inside the drawn circle but off its centre (0.8 x drawn radius, to the right)
  const k = s0.t.k;
  const drawnR = 5 * k;
  let ring = 0, ringTried = 0;
  const sampleRing = idx.filter((i) => inCanvas(pts[i]!)).slice(0, 60);
  for (const i of sampleRing) {
    const p = { x: pts[i]!.x + 0.8 * drawnR, y: pts[i]!.y };
    if (!inCanvas(p)) continue;
    // skip if another node centre is closer to the click point than node i
    let closer = false;
    for (let j = 0; j < n; j++) if (j !== i && Math.hypot(pts[j]!.x - p.x, pts[j]!.y - p.y) < Math.hypot(pts[i]!.x - p.x, pts[i]!.y - p.y)) closer = true;
    if (closer) continue;
    ringTried++;
    const v = vpos(g, p.x, p.y);
    await page.click(v.x, v.y);
    if ((await details()).startsWith(data.nodes[i].label + " (")) ring++;
    await clearDetails();
  }
  rec("R3b click inside the drawn circle at 0.8 radius from the centre (drawn radius " + drawnR.toFixed(1) + " bitmap px, hit radius 10 bitmap px)", ringTried === 0 ? null : ring === ringTried, `${ring} of ${ringTried} selected`);

  // R4 edge hover
  const iso = (m: { x: number; y: number }) => pts.every((p) => Math.hypot(p.x - m.x, p.y - m.y) > 14);
  let eTried = 0, eOk = 0;
  const hoverDetails = async (x: number, y: number) => {
    await page.mouse("mouseMoved", g.left + g.w / 2, g.top + 3);
    await page.mouse("mouseMoved", x, y);
    return details();
  };
  const tooltips = await page.eval<any>("({tooltipRole:document.querySelectorAll('[role=tooltip]').length,titleAttrs:document.querySelectorAll('[title]').length,canvasTitle:document.getElementById('rg-canvas').getAttribute('title')})");
  for (const e of data.edges.slice(0, 400)) {
    if (e[0] === e[1]) continue;
    const a = pts[e[0]]!, b = pts[e[1]]!;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    if (!inCanvas(m) || !iso(m)) continue;
    // all edge types of edges passing within 7 canvas px of the midpoint are acceptable
    const okTypes = new Set<string>();
    for (const f of data.edges) {
      const fa = pts[f[0]]!, fb = pts[f[1]]!;
      const dx = fb.x - fa.x, dy = fb.y - fa.y, len = dx * dx + dy * dy;
      const t = len ? Math.max(0, Math.min(1, ((m.x - fa.x) * dx + (m.y - fa.y) * dy) / len)) : 0;
      if (Math.hypot(fa.x + t * dx - m.x, fa.y + t * dy - m.y) <= 7) okTypes.add("Edge: " + data.edgeTypes[f[2]]);
    }
    eTried++;
    const v = vpos(g, m.x, m.y);
    if (okTypes.has(await hoverDetails(v.x, v.y))) eOk++;
    if (eTried >= 12) break;
  }
  rec("R4 edge hover shows 'Edge: <type>' in the details panel (not at the cursor) for edges drawn", eTried === 0 ? null : eOk === eTried, `${eOk} of ${eTried} edge midpoints; tooltip elements in the page: ${JSON.stringify(tooltips)}`);
  await page.mouse("mouseMoved", g.left + g.w / 2, g.top + 3);
  await clearDetails();

  // R5 wheel zoom keeps the node under the cursor
  const cand = idx.filter((i) => inCanvas(pts[i]!) && pts.every((p, j) => j === i || Math.hypot(p.x - pts[i]!.x, p.y - pts[i]!.y) > 30));
  const zoomNodes = (cand.length ? cand : idx.filter((i) => inCanvas(pts[i]!))).filter((_, q, arr) => q % Math.max(1, Math.floor(arr.length / 3)) === 0).slice(0, 3);
  for (const dir of ["out", "in"] as const) {
    let worst = 0, run = 0, kA = 0, kB = 0;
    for (const i of zoomNodes) {
      await page.navigate("file://" + file);
      const sa = await summary();
      const pa = bpos(sa, i);
      const v = vpos(g, pa.x, pa.y);
      await page.mouse("mouseMoved", v.x, v.y);
      await page.mouse("mouseWheel", v.x, v.y, { deltaX: 0, deltaY: dir === "in" ? -100 : 100 });
      const sb = await summary();
      const pb = bpos(sb, i);
      const vb = vpos(g, pb.x, pb.y);
      worst = Math.max(worst, Math.hypot(vb.x - v.x, vb.y - v.y));
      kA = sa.t.k; kB = sb.t.k; run++;
    }
    rec(`R5 wheel zoom ${dir}: node under the cursor stays under the cursor`, run === 0 ? null : worst < 2, `worst drift ${worst.toFixed(2)} css px over ${run} nodes; k ${kA.toFixed(3)} -> ${kB.toFixed(3)} (${dir === "in" ? "x1.15" : "x0.87"} expected, clamp 0.1 to 8)`);
  }
  await page.navigate("file://" + file);

  // R6 pan: a 100 css px drag moves the graph 100 css px
  s0 = await summary();
  const pn = zoomNodes[0] ?? 0;
  const pa = bpos(s0, pn);
  const va = vpos(g, pa.x, pa.y);
  const sx = g.left + g.w / 2, sy = g.top + g.h / 2;
  await page.mouse("mouseMoved", sx, sy);
  await page.mouse("mousePressed", sx, sy);
  for (let q = 1; q <= 10; q++) await page.mouse("mouseMoved", sx + q * 10, sy + q * 5, { buttons: 1 });
  await page.mouse("mouseReleased", sx + 100, sy + 50);
  const sb = await summary();
  const pb = bpos(sb, pn);
  const vb = vpos(g, pb.x, pb.y);
  rec("R6 pan: a (100, 50) css px drag moves the graph by (100, 50) css px", Math.abs(vb.x - va.x - 100) < 2 && Math.abs(vb.y - va.y - 50) < 2, `node moved by (${(vb.x - va.x).toFixed(1)}, ${(vb.y - va.y).toFixed(1)}) css px = (${(pb.x - pa.x).toFixed(1)}, ${(pb.y - pa.y).toFixed(1)}) bitmap px; k unchanged=${sb.t.k === s0.t.k}`);

  // R6b selection survives a pan drag that ends on the canvas; click after a drag that ends outside the canvas
  await page.navigate("file://" + file);
  s0 = await summary();
  const sel = idx.find((i) => inCanvas(pts[i]!))!;
  const pv = vpos(g, bpos(s0, sel).x, bpos(s0, sel).y);
  await page.click(pv.x, pv.y);
  const before = await details();
  const ex = g.left + g.w * 0.92, ey = g.top + g.h * 0.92;
  await page.mouse("mouseMoved", ex, ey);
  await page.mouse("mousePressed", ex, ey);
  for (let q = 1; q <= 5; q++) await page.mouse("mouseMoved", ex - q * 8, ey - q * 8, { buttons: 1 });
  await page.mouse("mouseReleased", ex - 40, ey - 40);
  const after = await details();
  rec("R6b selection kept after a pan drag that ends on the canvas (N15)", before !== "" && after === before, `details before=${JSON.stringify(before.slice(0, 30))} after=${JSON.stringify(after.slice(0, 30))}`);
  // drag that ends outside the canvas (over the aside), then one click on a node
  await page.navigate("file://" + file);
  const s1 = await summary();
  // choose the in-canvas node with the smallest y so a 40 css px drag downwards keeps it on the canvas
  let top = idx.find((i) => inCanvas(pts[i]!))!;
  for (const i of idx) if (inCanvas(pts[i]!) && pts[i]!.y < pts[top]!.y) top = i;
  const q1 = vpos(g, bpos(s1, top).x, bpos(s1, top).y);
  const dx0 = g.left + g.w * 0.5, dy0 = g.top + g.h - 6;
  await page.mouse("mouseMoved", dx0, dy0);
  await page.mouse("mousePressed", dx0, dy0);
  for (let q = 1; q <= 5; q++) await page.mouse("mouseMoved", dx0, dy0 + q * 8, { buttons: 1 });
  await page.mouse("mouseReleased", dx0, dy0 + 40);
  const s2 = await summary();
  const q2 = vpos(g, bpos(s2, top).x, bpos(s2, top).y);
  await page.click(q2.x, q2.y);
  const t2 = await details();
  rec("R6c first click after a drag that ended outside the canvas selects the node", t2.startsWith(data.nodes[top].label + " ("), `node moved by (${(q2.x - q1.x).toFixed(0)}, ${(q2.y - q1.y).toFixed(0)}) css px by the drag; click point inside canvas=${q2.y < g.top + g.h}; details after the click=${JSON.stringify(t2.slice(0, 40))}`);

  // R7 legend: swatch per type, count, same colours as the nodes
  await page.navigate("file://" + file);
  const sc = await summary();
  const leg = await page.eval<any>(`(function(){var L=document.getElementById('rg-legend');var kids=Array.prototype.slice.call(L.children);return {text:L.textContent,n:kids.length,items:kids.map(function(k){return {tag:k.tagName,text:k.textContent,bg:getComputedStyle(k).backgroundColor,w:k.getBoundingClientRect().width}})}})()`);
  const counts: Record<string, number> = {};
  for (const nd of data.nodes) counts[nd.type] = (counts[nd.type] ?? 0) + 1;
  const hexToRgb = (h: string) => { const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(h)!; return `rgb(${parseInt(m[1]!, 16)}, ${parseInt(m[2]!, 16)}, ${parseInt(m[3]!, 16)})`; };
  const drawnByType: Record<string, Set<string>> = {};
  for (let i = 0; i < n; i++) (drawnByType[data.nodes[i].type] ??= new Set()).add(hexToRgb(sc.fills[i].c));
  const legendByType: Record<string, string> = {};
  for (let q = 0; q + 1 < leg.items.length; q += 2) {
    const m = /^(.*) \((\d+)\)\s*$/.exec(leg.items[q + 1].text);
    if (m) legendByType[m[1]!] = leg.items[q].bg + "|" + m[2];
  }
  const types = Object.keys(counts).sort();
  const allMatch = types.every((t) => legendByType[t] && legendByType[t]!.split("|")[1] === String(counts[t]) && drawnByType[t]!.size === 1 && drawnByType[t]!.has(legendByType[t]!.split("|")[0]!));
  const distinct = new Set(types.map((t) => legendByType[t]?.split("|")[0]));
  rec("R7 legend has a swatch, a type name and a count for each type; node colour equals the swatch", n === 0 ? null : allMatch, `types=${types.length} legend child elements=${leg.n} swatch widths=${leg.items.filter((_: any, q: number) => q % 2 === 0).map((x: any) => x.w.toFixed(1)).join(",")} counts equal=${types.every((t) => legendByType[t]?.split("|")[1] === String(counts[t]))} each type drawn in one colour=${types.every((t) => drawnByType[t]!.size === 1)}`);
  rec("R7 distinct colours per type", types.length === 0 ? null : distinct.size === types.length, `${distinct.size} distinct colours for ${types.length} types`);
  rec("R7 legend text", null, JSON.stringify(leg.text));

  // R8 search
  const labels: string[] = data.nodes.map((x: any) => x.label);
  const typeText = async (text: string) => {
    await page.eval(`(function(){var s=document.getElementById('rg-search');s.focus();s.value=${JSON.stringify(text)};s.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    return (await summary(0)).rings.filter((r: any) => r.c === "#111827").length;
  };
  const expectCount = (q: string) => labels.filter((l) => l.toLowerCase().includes(q.trim().toLowerCase())).length;
  if (n > 0) {
    const probe = labels[Math.floor(n / 2)]!.slice(0, 4);
    for (const q of [labels[0]!.slice(0, 5), labels[0]!.slice(0, 5).toUpperCase(), labels[0]!.slice(1, 4), "zzzzqq", "a", "  " + probe + "  ", probe]) {
      const got = await typeText(q);
      rec(`R8 search ${JSON.stringify(q)}`, got === (q.trim() ? expectCount(q) : 0), `ringed=${got} expected=${q.trim() ? expectCount(q) : 0}`);
    }
    rec("R8 search cleared", (await typeText("")) === 0, "ringed after clearing = 0");
  }

  // R9 resize without reload: bitmap and clicks
  await page.navigate("file://" + file);
  await page.viewport(Math.max(700, Math.floor(VW * 0.7)), Math.max(600, Math.floor(VH * 0.8)));
  const g2 = await geom();
  const s3 = await summary();
  let rr = 0, rt = 0;
  for (const i of idx.slice(0, 40)) {
    const p = bpos(s3, i);
    if (p.x < 0 || p.x > g2.iw || p.y < 0 || p.y > g2.ih) continue;
    rt++;
    const v = vpos(g2, p.x, p.y);
    await page.click(v.x, v.y);
    if ((await details()).startsWith(data.nodes[i].label + " (")) rr++;
    await clearDetails();
  }
  rec("R9 viewport resized after load: bitmap size, aspect, click", null, `bitmap ${g.iw}x${g.ih} -> ${g2.iw}x${g2.ih} (no resize handler: unchanged=${g.iw === g2.iw && g.ih === g2.ih}); css box ${g.w.toFixed(0)}x${g.h.toFixed(0)} -> ${g2.w.toFixed(0)}x${g2.h.toFixed(0)}; css aspect ${(g2.w / g2.h).toFixed(2)} vs bitmap ${(g2.iw / g2.ih).toFixed(2)}; clicks on drawn nodes selected ${rr} of ${rt}`);
} finally {
  killChrome(chrome);
}
console.log("DONE", fails, "FAIL lines for", name, `${VW}x${VH}`);
process.exit(0);
