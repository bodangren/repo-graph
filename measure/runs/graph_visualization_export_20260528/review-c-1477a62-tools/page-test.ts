// Review C Phase 3: drive the exported page in headless Chrome over CDP (the export file is unmodified;
// a recorder script is injected with Page.addScriptToEvaluateOnNewDocument to log the canvas calls).
// Usage: bun page-test.ts <scratch-root> <html-file> [viewportW viewportH]
import { launch, killChrome, Page, RECORDER } from "./cdp";
import { Database } from "bun:sqlite";

const S = process.argv[2]!;
const file = process.argv[3]!;
const VW = Number(process.argv[4] ?? 1280);
const VH = Number(process.argv[5] ?? 800);
const dbPath = process.argv[6]; // optional: database for details comparison
const port = 9300 + Math.floor(Math.random() * 400);
const results: string[] = [];
const rec = (name: string, ok: boolean | null, detail: string) => {
  const line = `${ok === null ? "INFO" : ok ? "ok  " : "FAIL"} ${name}: ${detail}`;
  results.push(line);
  console.log(line);
};

const chrome = await launch(S, port, VW, VH);
try {
  const page = await Page.open(chrome);
  await page.viewport(VW, VH);
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: RECORDER });
  const ms = await page.navigate("file://" + file);
  const rendered = await page.eval<string>("document.body.dataset.rendered ?? 'unset'");
  const data = await page.eval<any>("JSON.parse(document.getElementById('rg-data').textContent)");
  const n = data.nodes.length;
  rec("T1 render", rendered === String(n), `data-rendered=${rendered} nodes=${n} load=${ms.toFixed(0)}ms console=${JSON.stringify(page.console)} exceptions=${JSON.stringify(page.exceptions)}`);
  const external = page.requests.filter((u) => !u.startsWith("file://"));
  rec("T1 requests", external.length === 0, `non-file requests=${external.length} ${external.slice(0, 3).join(",")}`);

  const geom = () => page.eval<any>(`(function(){var c=document.getElementById('rg-canvas');var r=c.getBoundingClientRect();return {left:r.left,top:r.top,w:r.width,h:r.height,iw:c.width,ih:c.height,dpr:devicePixelRatio,vw:innerWidth,vh:innerHeight}})()`);
  const summary = (limit?: number) => page.eval<any>(`window.__summary(${limit ?? 100000})`);
  const g = await geom();
  rec("T2 geometry", null, `viewport=${g.vw}x${g.vh} canvas css=${g.w.toFixed(0)}x${g.h.toFixed(0)} internal=${g.iw}x${g.ih} scaleX=${((g.w - 2) / g.iw).toFixed(3)} scaleY=${((g.h - 2) / g.ih).toFixed(3)} aspect css=${(g.w / g.h).toFixed(2)} internal=${(g.iw / g.ih).toFixed(2)}`);
  await page.screenshot(`${S}/out/shot-${file.split("/").pop()}-${VW}x${VH}-initial.png`);

  const s0 = await summary();
  // internal and viewport position of node i
  const internal = (s: any, i: number) => ({ x: s.fills[i].x * s.t.k + s.t.x, y: s.fills[i].y * s.t.k + s.t.y });
  const viewportPos = (ix: number, iy: number) => ({ x: g.left + 1 + (ix * (g.w - 2)) / g.iw, y: g.top + 1 + (iy * (g.h - 2)) / g.ih });
  const handlerPos = (ix: number, iy: number) => ({ x: g.left + ix, y: g.top + iy }); // what the click handler assumes

  // after fit: every node inside the internal canvas
  let outside = 0;
  for (let i = 0; i < n; i++) {
    const p = internal(s0, i);
    if (p.x < 0 || p.x > g.iw || p.y < 0 || p.y > g.ih) outside++;
  }
  rec("T2 fit", outside === 0, `nodes outside canvas after fit=${outside}; initial k=${s0.t.k.toFixed(3)} node radius on screen=${(5 * s0.t.k * (g.w - 2) / g.iw).toFixed(2)}css px`);

  // pick nodes whose nearest neighbour is far enough to click unambiguously
  const pts = Array.from({ length: n }, (_, i) => internal(s0, i));
  const idx = Array.from({ length: n }, (_, i) => i);
  const isolated = idx.filter((i) => {
    for (let j = 0; j < n; j++) if (j !== i && Math.hypot(pts[i]!.x - pts[j]!.x, pts[i]!.y - pts[j]!.y) < 30) return false;
    return true;
  }).slice(0, 12);

  // expected details from the DB
  let dbCounts: Map<string, { out: number; inn: number }> | null = null;
  if (dbPath) {
    const db = new Database(dbPath, { readonly: true });
    const ids = new Set<string>(data.nodes.map((x: any) => x.id));
    const rows = db.query("SELECT DISTINCT source, target, type FROM edges").all() as any[];
    dbCounts = new Map();
    for (const id of ids) dbCounts.set(id, { out: 0, inn: 0 });
    for (const r of rows) if (ids.has(r.source) && ids.has(r.target)) {
      dbCounts.get(r.source)!.out++;
      dbCounts.get(r.target)!.inn++;
    }
    db.close();
  }
  const details = () => page.eval<string>("document.getElementById('rg-details').textContent");
  const expectText = (i: number) => {
    const nd = data.nodes[i];
    let out = 0, inn = 0;
    for (const e of data.edges) { if (e[0] === i) out++; if (e[1] === i) inn++; }
    if (dbCounts) { const c = dbCounts.get(nd.id)!; out = c.out; inn = c.inn; }
    return `${nd.label} (${nd.type})\n${nd.file}\npackage_id: ${nd.package}\nIncoming: ${inn} · Outgoing: ${out}`;
  };

  // T3: click each isolated node at its visible position
  let hitVisible = 0, hitHandler = 0, detailsOk = 0;
  for (const i of isolated) {
    const p = internal(s0, i);
    const v = viewportPos(p.x, p.y);
    await page.click(v.x, v.y);
    if ((await details()) === expectText(i)) hitVisible++;
    await page.click(g.left + g.w / 2, g.top + 2); // reset selection (empty spot or not)
    const h = handlerPos(p.x, p.y);
    await page.click(h.x, h.y);
    const t = await details();
    if (t === expectText(i)) { hitHandler++; detailsOk++; }
    else console.log(`  DIAG node ${i} bitmap pos (${p.x.toFixed(0)}, ${p.y.toFixed(0)}) css box ${g.w.toFixed(0)}x${g.h.toFixed(0)} => handler-frame click point is ${p.x > g.w - 2 || p.y > g.h - 2 ? "OUTSIDE" : "inside"} the canvas box; ${JSON.stringify(data.nodes[i].label)}: got ${JSON.stringify(t)} expected ${JSON.stringify(expectText(i))}`);
  }
  rec("T3 click at visible node", isolated.length === 0 ? null : hitVisible === isolated.length, `${hitVisible} of ${isolated.length} isolated nodes show the right details when clicked where they are drawn`);
  rec("T3 click at handler coordinates", null, `${hitHandler} of ${isolated.length} nodes selected when clicking at (internal x,y) as CSS offset from the canvas corner (shows what the handler assumes: CSS px = canvas px)`);
  rec("T4 details text vs data/DB", isolated.length === 0 ? null : detailsOk === isolated.length, `${detailsOk} of ${isolated.length} details panels equal the expected 'label (type) / file / package_id / Incoming / Outgoing' text${dbPath ? " (counts from the DB)" : " (counts from data block)"}`);
  if (isolated.length) {
    const sample = isolated[0]!;
    const p = internal(s0, sample); const h = handlerPos(p.x, p.y);
    await page.click(h.x, h.y);
    rec("T4 sample", null, JSON.stringify(await details()));
    await page.screenshot(`${S}/out/shot-${file.split("/").pop()}-${VW}x${VH}-selected.png`);
  }
  await page.eval("document.getElementById('rg-details').textContent=''");

  // T5 search
  const labels: string[] = data.nodes.map((x: any) => x.label);
  const typeText = async (text: string) => {
    await page.eval(`(function(){var s=document.getElementById('rg-search');s.focus();s.value=${JSON.stringify(text)};s.dispatchEvent(new Event('input',{bubbles:true}));})()`);
    return (await summary(0)).rings.filter((r: any) => r.c === "#111827").length;
  };
  const expectCount = (q: string) => labels.filter((l) => l.toLowerCase().includes(q.trim().toLowerCase())).length;
  for (const q of ["alpha", "ALPHA", "lph", "zzzzqq", "a", "  alpha  "]) {
    const got = await typeText(q);
    const want = q.trim() ? expectCount(q) : 0;
    rec(`T5 search "${q}"`, got === want, `ringed nodes=${got} expected=${want}; non-matching nodes stay drawn (nodes drawn=${(await summary(0)).fills})`);
  }
  const cleared = await typeText("");
  rec("T5 clear", cleared === 0, `ringed nodes after clearing=${cleared}`);
  const sShot = await typeText(labels[0]!.slice(0, 3));
  await page.screenshot(`${S}/out/shot-${file.split("/").pop()}-${VW}x${VH}-search.png`);
  await typeText("");

  // T6 edge hover
  const edgeOf = (e: number[]) => {
    const a = pts[e[0]!]!, b = pts[e[1]!]!;
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  let edgeVisible = 0, edgeHandler = 0, tried = 0;
  const hoverText = async (x: number, y: number) => {
    await page.mouse("mouseMoved", g.left + g.w / 2, g.top + 3);
    await page.mouse("mouseMoved", x, y);
    return details();
  };
  for (const e of data.edges.slice(0, 40)) {
    // pick an edge whose midpoint is far from every node centre (so the hit is the edge, and the type text is the check)
    const m = edgeOf(e);
    if (idx.some((j) => Math.hypot(pts[j]!.x - m.x, pts[j]!.y - m.y) < 12)) continue;
    if (e[0] === e[1]) continue;
    tried++;
    const want = "Edge: " + data.edgeTypes[e[2]];
    const v = viewportPos(m.x, m.y);
    if ((await hoverText(v.x, v.y)) === want) edgeVisible++;
    const h = handlerPos(m.x, m.y);
    if ((await hoverText(h.x, h.y)) === want) edgeHandler++;
    if (tried >= 8) break;
  }
  rec("T6 edge hover at drawn midpoint", tried === 0 ? null : edgeVisible === tried, `${edgeVisible} of ${tried} edge midpoints show 'Edge: <type>' where the edge is drawn`);
  rec("T6 edge hover at handler coordinates", null, `${edgeHandler} of ${tried}`);

  // T7 wheel zoom around a drawn node
  if (isolated.length) {
    const i = isolated[0]!;
    const p = internal(s0, i);
    const v = viewportPos(p.x, p.y);
    await page.mouse("mouseMoved", v.x, v.y);
    await page.mouse("mouseWheel", v.x, v.y, { deltaX: 0, deltaY: -100 });
    const s1 = await summary(0).then(() => summary());
    const p1 = internal(s1, i);
    const v1 = viewportPos(p1.x, p1.y);
    rec("T7 wheel zoom in changes k", s1.t.k > s0.t.k, `k ${s0.t.k.toFixed(3)} -> ${s1.t.k.toFixed(3)} (x1.15 expected)`);
    rec("T7 point under cursor stays under cursor", Math.hypot(v1.x - v.x, v1.y - v.y) < 2, `node drawn at css (${v.x.toFixed(1)}, ${v.y.toFixed(1)}) before the wheel, (${v1.x.toFixed(1)}, ${v1.y.toFixed(1)}) after: moved ${Math.hypot(v1.x - v.x, v1.y - v.y).toFixed(1)} css px`);
    for (let k = 0; k < 40; k++) await page.mouse("mouseWheel", v.x, v.y, { deltaX: 0, deltaY: 100 });
    const s2 = await summary();
    rec("T7 zoom out clamps", null, `k after 40 wheel-out steps = ${s2.t.k.toFixed(3)} (kMin 0.1)`);
    for (let k = 0; k < 60; k++) await page.mouse("mouseWheel", v.x, v.y, { deltaX: 0, deltaY: -100 });
    const s3 = await summary();
    rec("T7 zoom in clamps", null, `k after 60 wheel-in steps = ${s3.t.k.toFixed(3)} (kMax 8)`);
    await page.screenshot(`${S}/out/shot-${file.split("/").pop()}-${VW}x${VH}-zoomed.png`);
  }

  // T8 drag pan (reload for a fresh view)
  await page.navigate("file://" + file);
  const sa = await summary();
  const pa = internal(sa, isolated[0] ?? 0);
  const va = viewportPos(pa.x, pa.y);
  const startX = g.left + g.w / 2, startY = g.top + g.h / 2;
  await page.mouse("mouseMoved", startX, startY);
  await page.mouse("mousePressed", startX, startY);
  for (let k = 1; k <= 10; k++) await page.mouse("mouseMoved", startX + k * 10, startY + k * 5, { buttons: 1 });
  await page.mouse("mouseReleased", startX + 100, startY + 50);
  const sb = await summary();
  const pb = internal(sb, isolated[0] ?? 0);
  const vb = viewportPos(pb.x, pb.y);
  rec("T8 drag pans", sb.t.x !== sa.t.x, `view translate (${sa.t.x.toFixed(1)}, ${sa.t.y.toFixed(1)}) -> (${sb.t.x.toFixed(1)}, ${sb.t.y.toFixed(1)}) for a drag of (100, 50) css px; k unchanged=${sb.t.k === sa.t.k}`);
  rec("T8 pan follows the pointer", Math.abs(vb.x - va.x - 100) < 2 && Math.abs(vb.y - va.y - 50) < 2, `node moved on screen by (${(vb.x - va.x).toFixed(1)}, ${(vb.y - va.y).toFixed(1)}) css px for a (100, 50) drag`);
  // selection after a drag
  const dtext = await details();
  rec("T8 drag leaves details alone", null, `details text after drag=${JSON.stringify(dtext)}`);

  // T9 legend
  const legendText = await page.eval<string>("document.getElementById('rg-legend').textContent");
  const counts: Record<string, number> = {};
  for (const nd of data.nodes) counts[nd.type] = (counts[nd.type] ?? 0) + 1;
  const want = Object.keys(counts).sort().map((t) => `${t} (${counts[t]})`).join(" · ");
  const legendHasSwatch = await page.eval<boolean>("document.getElementById('rg-legend').children.length > 0");
  rec("T9 legend text", legendText === want, `legend=${JSON.stringify(legendText)} expected=${JSON.stringify(want)}`);
  rec("T9 legend has color swatches", legendHasSwatch, `child elements in #rg-legend = ${legendHasSwatch ? ">0" : "0 (plain text)"}`);
  const sc = await summary();
  const colorsByType: Record<string, Set<string>> = {};
  const typesByColor: Record<string, Set<string>> = {};
  for (let i = 0; i < n; i++) {
    const t = data.nodes[i].type, c = sc.fills[i].c;
    (colorsByType[t] ??= new Set()).add(c);
    (typesByColor[c] ??= new Set()).add(t);
  }
  const mixed = Object.entries(colorsByType).filter(([, v]) => v.size > 1).length;
  const shared = Object.entries(typesByColor).filter(([, v]) => v.size > 1).length;
  rec("T9 color encodes type", mixed === 0 && shared === 0, `types drawn in more than one color=${mixed} of ${Object.keys(colorsByType).length}; colors shared by more than one type=${shared} of ${Object.keys(typesByColor).length}`);

  // T12 keyboard
  await page.navigate("file://" + file);
  const focusOrder: string[] = [];
  for (let k = 0; k < 4; k++) {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
    focusOrder.push(await page.eval<string>("document.activeElement ? (document.activeElement.id || document.activeElement.tagName) : 'none'"));
  }
  rec("T12 keyboard focus order", null, `Tab x4 reaches: ${focusOrder.join(" -> ")}; canvas focusable=${focusOrder.includes("rg-canvas")}`);
  await page.eval("document.getElementById('rg-search').focus()");
  const before = (await summary(0)).draws;
  for (const key of ["+", "ArrowLeft", "ArrowRight", "Enter"]) {
    await page.send("Input.dispatchKeyEvent", { type: "keyDown", key, text: key.length === 1 ? key : undefined });
    await page.send("Input.dispatchKeyEvent", { type: "keyUp", key });
  }
  rec("T12 keys in the search box", null, `redraws caused by '+', arrows, Enter in the search box: ${(await summary(0)).draws - before - 1} (a '+' types into the box and matches ${await page.eval("document.getElementById('rg-search').value")})`);
} finally {
  killChrome(chrome);
}
console.log("DONE", results.filter((r) => r.startsWith("FAIL")).length, "FAIL lines");
process.exit(0);
