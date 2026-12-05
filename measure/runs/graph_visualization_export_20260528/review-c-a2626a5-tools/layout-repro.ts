// Review C r2 (a2626a5): minimal reproducer for the layout divergence on hub nodes (no browser).
// Usage: bun layout-repro.ts <path to graphing-tools/export-layout.ts>
const mod = await import(process.argv[2]!);
const computeLayout = mod.computeLayout as (n: number, e: Array<[number, number]>) => { x: number[]; y: number[] };

function span(layout: { x: number[]; y: number[] }): number {
  let maxAbs = 0;
  for (let i = 0; i < layout.x.length; i++) maxAbs = Math.max(maxAbs, Math.abs(layout.x[i]!), Math.abs(layout.y[i]!));
  return maxAbs;
}

// star graph: node 0 is a hub that links to every other node (a file node that contains its functions)
for (const n of [5, 9, 12, 17, 20, 30, 50, 100, 200, 500, 1000]) {
  const edges: Array<[number, number]> = [];
  for (let i = 1; i < n; i++) edges.push([0, i]);
  const L = computeLayout(n, edges);
  const base = Math.sqrt(n) * 14;
  console.log(`star n=${n} hub degree=${n - 1}: max |coordinate| = ${span(L).toExponential(2)} (start radius ${base.toFixed(0)})${span(L) > 10 * base ? "  DIVERGED" : ""}`);
}
// ring graph (all degrees 2) and a path: no hub
for (const n of [20, 200, 2000]) {
  const ring: Array<[number, number]> = [];
  for (let i = 0; i < n; i++) ring.push([i, (i + 1) % n]);
  const L = computeLayout(n, ring);
  console.log(`ring n=${n}: max |coordinate| = ${span(L).toExponential(2)}`);
}
// several hubs with 30 leaves each, plus the hubs joined to a root
for (const hubs of [3, 10, 40]) {
  const n = 1 + hubs * 31;
  const edges: Array<[number, number]> = [];
  for (let h = 0; h < hubs; h++) {
    const hub = 1 + h * 31;
    edges.push([0, hub]);
    for (let l = 1; l <= 30; l++) edges.push([hub, hub + l]);
  }
  const L = computeLayout(n, edges);
  console.log(`tree: ${hubs} hubs with 30 leaves (n=${n}): max |coordinate| = ${span(L).toExponential(2)}`);
}
